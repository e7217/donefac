import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { User, WorkspaceMember, WorkspaceRole } from '../shared/types.js';
import type { Store } from './store.js';

const scrypt = promisify(scryptCallback) as (password: string, salt: Buffer, length: number, options: { N: number; r: number; p: number }) => Promise<Buffer>;
const SCRYPT = { N: 16_384, r: 8, p: 1 } as const;
const HASH_BYTES = 64;
export const PASSWORD_MIN_LENGTH = 10;
const PASSWORD_MAX_LENGTH = 200;
const SESSION_ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_IDLE_MS = 14 * 24 * 60 * 60 * 1000;
const SESSION_TOUCH_MS = 10 * 60 * 1000;
const PASSWORD_LINK_MS = 72 * 60 * 60 * 1000;
const FAILURES_BEFORE_DELAY = 5;
const MAX_DELAY_MS = 30_000;

export class AccountError extends Error {
  constructor(public status: number, message: string, public details?: unknown) { super(message); }
}
const fail = (status: number, message: string, details?: unknown): never => { throw new AccountError(status, message, details); };

type Credential = { userId: string; passwordHash: string; changedAt: string; lastSignInAt: string | null };
type SessionRecord = { userId: string; createdAt: string; lastSeenAt: string; expiresAt: string };
type PasswordLinkRecord = { userId: string; createdBy: string | null; createdAt: string; expiresAt: string; usedAt: string | null };
type MemberRecord = { userId: string; role: WorkspaceRole; disabledAt: string | null; version: number; updatedAt: string };
export type SignedIn = { userId: string; token: string };

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const tokenShape = /^[A-Za-z0-9_-]{43}$/;

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, HASH_BYTES, SCRYPT);
  return `scrypt:${SCRYPT.N}:${SCRYPT.r}:${SCRYPT.p}:${salt.toString('base64')}:${hash.toString('base64')}`;
}
async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split(':');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
// A fixed hash keeps an unknown email from answering faster than a wrong password.
let decoyHash: Promise<string> | undefined;

export function validatePassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) fail(400, `비밀번호는 ${PASSWORD_MIN_LENGTH}자 이상이어야 합니다.`, { reason: 'weak_password' });
  if ((password as string).length > PASSWORD_MAX_LENGTH) fail(400, `비밀번호는 ${PASSWORD_MAX_LENGTH}자 이하로 입력해 주세요.`, { reason: 'weak_password' });
  return password as string;
}

/**
 * Personal sign-in for the workspace: password credentials, sessions, one-time
 * password links and the workspace role of each team member.
 *
 * An account is the team member (`users`) with the same ID, so assignments,
 * authorship and history keep their references. Account tables live next to the
 * workspace data so physical backups include them; JSON workspace exports do not.
 */
export class AccountService {
  private failures = new Map<string, { count: number; until: number }>();
  private revokedListeners = new Set<(userId: string, tokenHashes: string[]) => void>();
  private setup: string | null = null;

  constructor(private readonly store: Store, private readonly clock: () => number = Date.now) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS account_credentials(user_id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS account_sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS account_sessions_user ON account_sessions(user_id);
      CREATE TABLE IF NOT EXISTS account_password_links(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS account_password_links_user ON account_password_links(user_id);
      CREATE TABLE IF NOT EXISTS workspace_members(user_id TEXT PRIMARY KEY, json TEXT NOT NULL);`);
  }

  private now() { return new Date(this.clock()).toISOString(); }
  private user(userId: string) { return this.store.get<User>('users', userId); }
  private credential(userId: string): Credential | undefined {
    const row = this.store.db.prepare('SELECT json FROM account_credentials WHERE user_id=?').get(userId) as { json: string } | undefined;
    return row ? JSON.parse(row.json) : undefined;
  }
  private memberRecord(userId: string): MemberRecord {
    const row = this.store.db.prepare('SELECT json FROM workspace_members WHERE user_id=?').get(userId) as { json: string } | undefined;
    return row ? JSON.parse(row.json) : { userId, role: 'member', disabledAt: null, version: 0, updatedAt: '' };
  }
  private writeMember(record: MemberRecord) {
    this.store.db.prepare('INSERT INTO workspace_members(user_id,json) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET json=excluded.json').run(record.userId, JSON.stringify(record));
  }

  onSessionsRevoked(listener: (userId: string, tokenHashes: string[]) => void) {
    this.revokedListeners.add(listener);
    return () => { this.revokedListeners.delete(listener); };
  }

  // ---- Members -------------------------------------------------------------

  member(userId: string): WorkspaceMember | undefined {
    if (!this.user(userId)) return undefined;
    const record = this.memberRecord(userId);
    const credential = this.credential(userId);
    return { userId, role: record.role, disabledAt: record.disabledAt, activated: Boolean(credential), lastSignInAt: credential?.lastSignInAt ?? null, version: record.version };
  }
  members(): WorkspaceMember[] {
    return this.store.all<User>('users').map(user => this.member(user.id)!);
  }
  role(userId: string): WorkspaceRole { return this.memberRecord(userId).role; }
  isActive(userId: string) { return Boolean(this.user(userId)) && !this.memberRecord(userId).disabledAt; }
  private activeAdmins(): string[] {
    return this.store.all<User>('users').map(user => user.id).filter(id => {
      const record = this.memberRecord(id);
      return record.role === 'admin' && !record.disabledAt;
    });
  }
  /** True when at least one active administrator can sign in. */
  hasSignInAdmin() { return this.activeAdmins().some(id => this.credential(id)); }

  private changeMember(userId: string, expectedVersion: unknown, change: (record: MemberRecord) => MemberRecord) {
    return this.store.transaction(() => {
      if (!this.user(userId)) fail(404, '팀원을 찾을 수 없습니다.');
      const record = this.memberRecord(userId);
      if (expectedVersion !== record.version) fail(409, '다른 관리자가 먼저 팀원 정보를 바꿨습니다. 목록을 다시 불러와 주세요.', { reason: 'member_changed', current: this.member(userId) });
      const next = change(record);
      if (next.role === record.role && next.disabledAt === record.disabledAt) return this.member(userId)!;
      const admins = this.activeAdmins();
      if (admins.length === 1 && admins[0] === userId && (next.role !== 'admin' || next.disabledAt)) {
        fail(409, '마지막 관리자는 역할을 바꾸거나 비활성화할 수 없습니다. 다른 팀원을 먼저 관리자로 지정해 주세요.', { reason: 'last_admin' });
      }
      this.writeMember({ ...next, version: record.version + 1, updatedAt: this.now() });
      return this.member(userId)!;
    });
  }
  setRole(userId: string, role: unknown, expectedVersion: unknown): WorkspaceMember {
    if (role !== 'admin' && role !== 'member') fail(400, '관리자 또는 멤버 역할을 선택해 주세요.');
    return this.changeMember(userId, expectedVersion, record => ({ ...record, role: role as WorkspaceRole }));
  }
  setDisabled(userId: string, disabled: unknown, expectedVersion: unknown, actorId: string): WorkspaceMember {
    if (typeof disabled !== 'boolean') fail(400, '비활성화 여부를 지정해 주세요.');
    if (disabled && userId === actorId) fail(409, '자신의 계정은 비활성화할 수 없습니다.', { reason: 'self' });
    const member = this.changeMember(userId, expectedVersion, record => ({ ...record, disabledAt: disabled ? (record.disabledAt ?? this.now()) : null }));
    if (disabled) this.revokeUserSessions(userId);
    return member;
  }
  /** Browser test server only: makes the automatically signed-in first member the administrator. */
  grantAdminIfNone(userId: string) {
    this.store.transaction(() => { if (!this.activeAdmins().length) this.grantAdmin(userId); });
  }
  /** Gives the role directly, without version checks. Used for the first administrator. */
  private grantAdmin(userId: string) {
    const record = this.memberRecord(userId);
    if (record.role === 'admin' && !record.disabledAt) return;
    this.writeMember({ ...record, role: 'admin', disabledAt: null, version: record.version + 1, updatedAt: this.now() });
  }

  // ---- First administrator ---------------------------------------------------

  /** A one-time token, kept in memory, while no administrator can sign in. */
  setupToken(): string | null {
    if (this.hasSignInAdmin()) { this.setup = null; return null; }
    this.setup ??= newToken();
    return this.setup;
  }
  setupRequired() { return !this.hasSignInAdmin(); }
  /** `requireToken: false` is only for loopback servers that already trust local requests. */
  async completeSetup(token: unknown, input: { name: unknown; email: unknown; password: unknown },
    ensureUser: (name: unknown, email: unknown) => User, requireToken = true): Promise<SignedIn> {
    const password = validatePassword(input.password);
    const expected = this.setupToken();
    if (!expected || (requireToken && (typeof token !== 'string' || token.length !== expected.length ||
        !timingSafeEqual(Buffer.from(token), Buffer.from(expected))))) {
      fail(403, '관리자 설정 링크가 올바르지 않거나 이미 사용되었습니다. 서버 로그에 새로 표시된 링크를 사용해 주세요.', { reason: 'invalid_setup' });
    }
    const passwordHash = await hashPassword(password);
    const userId = this.store.transaction(() => {
      if (this.hasSignInAdmin() || this.setup !== expected) fail(409, '관리자 설정이 이미 끝났습니다. 로그인해 주세요.', { reason: 'setup_done' });
      const user = ensureUser(input.name, input.email);
      this.writeCredential(user.id, passwordHash);
      this.grantAdmin(user.id);
      return user.id;
    });
    this.setup = null;
    return { userId, token: this.createSession(userId) };
  }

  // ---- Passwords --------------------------------------------------------------

  private writeCredential(userId: string, passwordHash: string) {
    const previous = this.credential(userId);
    const record: Credential = { userId, passwordHash, changedAt: this.now(), lastSignInAt: previous?.lastSignInAt ?? null };
    this.store.db.prepare('INSERT INTO account_credentials(user_id,json) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET json=excluded.json').run(userId, JSON.stringify(record));
  }
  private throttleKey(email: string) { return email.trim().toLowerCase(); }
  private checkThrottle(key: string) {
    const entry = this.failures.get(key);
    if (entry && entry.until > this.clock()) {
      fail(429, `로그인 시도가 많습니다. ${Math.ceil((entry.until - this.clock()) / 1000)}초 뒤에 다시 시도해 주세요.`, { reason: 'throttled' });
    }
  }
  private recordFailure(key: string) {
    const count = (this.failures.get(key)?.count ?? 0) + 1;
    const delay = count < FAILURES_BEFORE_DELAY ? 0 : Math.min(MAX_DELAY_MS, 1000 * 2 ** (count - FAILURES_BEFORE_DELAY));
    this.failures.set(key, { count, until: this.clock() + delay });
    if (this.failures.size > 10_000) this.failures.delete(this.failures.keys().next().value!);
  }

  async signIn(email: unknown, password: unknown): Promise<SignedIn> {
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      fail(400, '이메일과 비밀번호를 입력해 주세요.');
    }
    const key = this.throttleKey(email as string);
    this.checkThrottle(key);
    const row = this.store.db.prepare('SELECT json FROM users WHERE email=? COLLATE NOCASE').get((email as string).trim()) as { json: string } | undefined;
    const user = row ? JSON.parse(row.json) as User : undefined;
    const credential = user ? this.credential(user.id) : undefined;
    decoyHash ??= hashPassword('decoy-password-never-used');
    const matched = await passwordMatches(password as string, credential?.passwordHash ?? await decoyHash) && Boolean(credential);
    if (!user || !matched) {
      this.recordFailure(key);
      return fail(401, '이메일 또는 비밀번호가 맞지 않습니다.', { reason: 'invalid_credentials' });
    }
    if (this.memberRecord(user.id).disabledAt) fail(403, '비활성화된 계정입니다. 워크스페이스 관리자에게 문의해 주세요.', { reason: 'disabled' });
    this.failures.delete(key);
    return { userId: user.id, token: this.createSession(user.id) };
  }

  async changePassword(userId: string, currentPassword: unknown, nextPassword: unknown, keepToken: string): Promise<void> {
    const password = validatePassword(nextPassword);
    const credential = this.credential(userId);
    if (!credential || typeof currentPassword !== 'string' || !await passwordMatches(currentPassword, credential.passwordHash)) {
      fail(400, '현재 비밀번호가 맞지 않습니다.', { reason: 'invalid_credentials' });
    }
    this.writeCredential(userId, await hashPassword(password));
    this.revokeUserSessions(userId, keepToken);
  }

  // ---- One-time password links ------------------------------------------------

  /** Creates an activation (or reset) link and retires the member's earlier unused links. */
  createPasswordLink(userId: string, createdBy: string | null): { token: string; expiresAt: string } {
    return this.store.transaction(() => {
      if (!this.user(userId)) fail(404, '팀원을 찾을 수 없습니다.');
      if (this.memberRecord(userId).disabledAt) fail(409, '비활성화된 팀원에게는 링크를 만들 수 없습니다. 먼저 다시 활성화해 주세요.', { reason: 'disabled' });
      this.store.db.prepare('DELETE FROM account_password_links WHERE user_id=?').run(userId);
      const token = newToken();
      const record: PasswordLinkRecord = { userId, createdBy, createdAt: this.now(), expiresAt: new Date(this.clock() + PASSWORD_LINK_MS).toISOString(), usedAt: null };
      this.store.db.prepare('INSERT INTO account_password_links(token_hash,user_id,json) VALUES(?,?,?)').run(hashToken(token), userId, JSON.stringify(record));
      return { token, expiresAt: record.expiresAt };
    });
  }
  private passwordLink(token: unknown): PasswordLinkRecord {
    const invalid = () => fail(404, '링크가 만료되었거나 이미 사용되었습니다. 관리자에게 새 링크를 요청해 주세요.', { reason: 'invalid_link' });
    if (typeof token !== 'string' || !tokenShape.test(token)) return invalid();
    const row = this.store.db.prepare('SELECT json FROM account_password_links WHERE token_hash=?').get(hashToken(token)) as { json: string } | undefined;
    const record = row ? JSON.parse(row.json) as PasswordLinkRecord : undefined;
    if (!record || record.usedAt || Date.parse(record.expiresAt) <= this.clock() || !this.isActive(record.userId)) return invalid();
    return record;
  }
  passwordLinkInfo(token: unknown) {
    const record = this.passwordLink(token);
    const user = this.user(record.userId)!;
    return { name: user.name, email: user.email, activated: Boolean(this.credential(user.id)), expiresAt: record.expiresAt };
  }
  async usePasswordLink(token: unknown, password: unknown): Promise<SignedIn> {
    const chosen = validatePassword(password);
    this.passwordLink(token);
    const passwordHash = await hashPassword(chosen);
    const userId = this.store.transaction(() => {
      const record = this.passwordLink(token);
      this.store.db.prepare('DELETE FROM account_password_links WHERE user_id=?').run(record.userId);
      this.writeCredential(record.userId, passwordHash);
      return record.userId;
    });
    this.revokeUserSessions(userId);
    return { userId, token: this.createSession(userId) };
  }

  // ---- Sessions -------------------------------------------------------------

  createSession(userId: string): string {
    const token = newToken();
    const now = this.now();
    const record: SessionRecord = { userId, createdAt: now, lastSeenAt: now, expiresAt: new Date(this.clock() + SESSION_ABSOLUTE_MS).toISOString() };
    this.store.transaction(() => {
      this.store.db.prepare('INSERT INTO account_sessions(token_hash,user_id,json) VALUES(?,?,?)').run(hashToken(token), userId, JSON.stringify(record));
      const credential = this.credential(userId);
      if (credential) this.store.db.prepare('UPDATE account_credentials SET json=? WHERE user_id=?').run(JSON.stringify({ ...credential, lastSignInAt: now }), userId);
    });
    return token;
  }
  /** Returns the signed-in member for a session token, or undefined when it no longer applies. */
  session(token: string | undefined): { userId: string; tokenHash: string } | undefined {
    if (!token || !tokenShape.test(token)) return undefined;
    const tokenHash = hashToken(token);
    const row = this.store.db.prepare('SELECT json FROM account_sessions WHERE token_hash=?').get(tokenHash) as { json: string } | undefined;
    if (!row) return undefined;
    const record = JSON.parse(row.json) as SessionRecord;
    const now = this.clock();
    if (Date.parse(record.expiresAt) <= now || Date.parse(record.lastSeenAt) + SESSION_IDLE_MS <= now || !this.isActive(record.userId)) {
      this.store.db.prepare('DELETE FROM account_sessions WHERE token_hash=?').run(tokenHash);
      return undefined;
    }
    if (Date.parse(record.lastSeenAt) + SESSION_TOUCH_MS <= now) {
      this.store.db.prepare('UPDATE account_sessions SET json=? WHERE token_hash=?').run(JSON.stringify({ ...record, lastSeenAt: this.now() }), tokenHash);
    }
    return { userId: record.userId, tokenHash };
  }
  signOut(token: string | undefined) {
    if (!token || !tokenShape.test(token)) return;
    const tokenHash = hashToken(token);
    const row = this.store.db.prepare('SELECT user_id AS userId FROM account_sessions WHERE token_hash=?').get(tokenHash) as { userId: string } | undefined;
    this.store.db.prepare('DELETE FROM account_sessions WHERE token_hash=?').run(tokenHash);
    if (row) for (const listener of this.revokedListeners) listener(row.userId, [tokenHash]);
  }
  revokeUserSessions(userId: string, keepToken?: string) {
    const keep = keepToken ? hashToken(keepToken) : null;
    const hashes = (this.store.db.prepare('SELECT token_hash AS tokenHash FROM account_sessions WHERE user_id=?').all(userId) as { tokenHash: string }[])
      .map(row => row.tokenHash).filter(hash => hash !== keep);
    for (const hash of hashes) this.store.db.prepare('DELETE FROM account_sessions WHERE token_hash=?').run(hash);
    if (hashes.length) for (const listener of this.revokedListeners) listener(userId, hashes);
  }
}
