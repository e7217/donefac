import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import type { AuthSession, PasswordLink, User } from '../shared/types.js';
import { AccountError, AccountService } from './accounts.js';
import type { Store } from './store.js';

/**
 * `session`: every browser API request needs a personal sign-in; the acting team
 * member is the signed-in account and cannot be chosen by the client.
 * `trusted-header`: the legacy development mode where `X-Actor-Id` names the
 * actor. Only tests construct the app this way; no environment variable enables it.
 */
export type IdentityMode = 'session' | 'trusted-header';
export interface IdentityOptions {
  mode: IdentityMode;
  /** Use the `__Host-` cookie with `Secure` (HTTPS team address). */
  secureCookie: boolean;
  /**
   * Browser test server only: enables `POST /api/auth/test-session`, signs a page in as
   * the first member when it has no session, and lets requests without a session
   * cookie (Playwright API fixtures) keep the trusted `X-Actor-Id` behaviour.
   */
  testLogin?: boolean;
}
type Hooks = {
  store: Store;
  accounts: AccountService;
  apiKeyRequest: (request: Request) => boolean;
  /** Creates the first administrator's member profile, or returns the existing one with that email. */
  ensureSetupUser: (name: unknown, email: unknown) => User;
  activity: (actorId: string, resourceType: string, resourceId: string, action: string, detail?: string) => void;
};
type Signed = { userId: string; tokenHash: string };

const NO_AUTO_SESSION_HEADER = 'x-donefac-test-no-auto-session';
const json = (response: Response, status: number, body: unknown) => response.status(status).set('Cache-Control', 'no-store').json(body);
const accountFailure = (response: Response, error: unknown, next: NextFunction) => {
  if (error instanceof AccountError) return json(response, error.status, { error: error.message, details: error.details });
  next(error);
};
const handle = (action: (request: Request, response: Response) => Promise<unknown> | unknown): RequestHandler =>
  (request, response, next) => { Promise.resolve().then(() => action(request, response)).catch(error => accountFailure(response, error, next)); };

/** Admin-only operations that change workspace-wide settings or membership. */
const adminOnly: { method: string; path: RegExp }[] = [
  { method: 'POST', path: /^\/api\/users$/ },
  { method: 'PATCH', path: /^\/api\/workspace-members\/[^/]+$/ },
  { method: 'POST', path: /^\/api\/workspace-members\/[^/]+\/password-link$/ },
  { method: 'GET', path: /^\/api\/export$/ },
  { method: 'POST', path: /^\/api\/import$/ },
  { method: 'PATCH', path: /^\/api\/integrations\/gitlab$/ },
  { method: 'POST', path: /^\/api\/integrations\/gitlab\/project-webhook-register$/ },
  { method: '*', path: /^\/api\/automation-rules(?:\/[^/]+)?$/ },
  { method: '*', path: /^\/api\/webhook-endpoints(?:\/.*)?$/ },
  { method: 'POST', path: /^\/api\/webhook-deliveries\/[^/]+\/retry$/ },
  { method: '*', path: /^\/api\/legacy-import\/packages(?:\/[^/]+)?$/ },
  { method: 'POST', path: /^\/api\/migrations\/.+$/ },
];
const requiresAdmin = (method: string, path: string) =>
  adminOnly.some(rule => (rule.method === method || (rule.method === '*' && method !== 'GET' && method !== 'HEAD')) && rule.path.test(path));

export class Identity {
  private signed = new WeakMap<IncomingMessage, Signed>();
  private sockets = new Map<string, Set<Duplex>>();
  readonly cookieName: string;

  constructor(private readonly options: IdentityOptions, private readonly hooks: Hooks) {
    this.cookieName = options.secureCookie ? '__Host-donefac-session' : 'donefac-session';
    hooks.accounts.onSessionsRevoked((_userId, hashes) => {
      for (const hash of hashes) {
        for (const socket of this.sockets.get(hash) ?? []) socket.destroy();
        this.sockets.delete(hash);
      }
    });
  }
  get sessionMode() { return this.options.mode === 'session'; }

  private token(request: IncomingMessage): string | undefined {
    let token: string | undefined;
    for (const entry of (request.headers.cookie ?? '').split(';')) {
      const cookie = entry.trim();
      if (!cookie.startsWith(`${this.cookieName}=`)) continue;
      if (token !== undefined) return undefined;
      token = cookie.slice(this.cookieName.length + 1);
    }
    return token;
  }
  private setCookie(response: Response, token: string, maxAgeSeconds: number) {
    response.append('Set-Cookie', `${this.cookieName}=${token}; Max-Age=${maxAgeSeconds}; Path=/; HttpOnly; SameSite=Lax${this.options.secureCookie ? '; Secure' : ''}`);
  }
  private signIn(response: Response, token: string) { this.setCookie(response, token, 30 * 24 * 60 * 60); }
  private clearCookie(response: Response) { this.setCookie(response, '', 0); }
  private session(request: IncomingMessage): Signed | undefined {
    const known = this.signed.get(request);
    if (known) return known;
    const found = this.hooks.accounts.session(this.token(request));
    if (found) this.signed.set(request, found);
    return found;
  }
  /** The signed-in member for this request, if the request carries a valid session. */
  signedInUser(request: Request): string | undefined { return this.session(request)?.userId; }
  private describe(userId: string): AuthSession {
    const user = this.hooks.store.get<User>('users', userId)!;
    return { status: 'authenticated', user, role: this.hooks.accounts.role(userId) };
  }
  private anonymous(): AuthSession {
    const setupRequired = this.hooks.accounts.setupRequired();
    // A loopback server with no members at all lets the local operator create the first administrator directly.
    const localSetup = setupRequired && this.options.testLogin === true && this.hooks.store.all<User>('users').length === 0;
    return { status: 'anonymous', setupRequired, ...(localSetup ? { localSetup: true } : {}) };
  }

  /** Runs before body parsing. Binds the actor of every browser API request to its session. */
  installAuthentication(app: Express) {
    app.use((request: Request, response: Response, next: NextFunction) => {
      const path = request.path;
      if (!path.startsWith('/api/') || this.hooks.apiKeyRequest(request)) return next();
      if (path === '/api/health' || path.startsWith('/api/auth/') ||
          (path === '/api/integrations/gitlab/webhook' && request.method === 'POST')) return next();
      if (!this.sessionMode) return next();
      const session = this.session(request);
      if (!session) {
        if (this.options.testLogin && !this.token(request)) return next();
        return json(response, 401, { error: '로그인이 필요합니다. 다시 로그인해 주세요.', details: { reason: 'unauthenticated' } });
      }
      if (request.method !== 'GET' && request.method !== 'HEAD' && request.header('Sec-Fetch-Site') === 'cross-site') {
        return json(response, 403, { error: '다른 사이트에서 보낸 요청은 처리하지 않습니다.' });
      }
      request.headers['x-actor-id'] = session.userId;
      if (requiresAdmin(request.method, path) && this.hooks.accounts.role(session.userId) !== 'admin') {
        return json(response, 403, { error: '워크스페이스 관리자만 할 수 있는 작업입니다.', details: { reason: 'admin_required' } });
      }
      next();
    });
  }
  installRoutes(app: Express) {
    const { accounts } = this.hooks;
    const current = (request: Request) => {
      if (this.sessionMode) return this.session(request)?.userId;
      const id = request.header('X-Actor-Id');
      return id && this.hooks.store.get('users', id) ? id : undefined;
    };
    const requireSignedIn = (request: Request) => current(request) ?? (() => { throw new AccountError(401, '로그인이 필요합니다.', { reason: 'unauthenticated' }); })();
    const requireAdmin = (request: Request) => {
      const userId = requireSignedIn(request);
      if (this.sessionMode && accounts.role(userId) !== 'admin') throw new AccountError(403, '워크스페이스 관리자만 할 수 있는 작업입니다.', { reason: 'admin_required' });
      return userId;
    };
    const signedIn = (response: Response, token: string, userId: string) => {
      this.signIn(response, token);
      json(response, 200, this.describe(userId));
    };

    app.get('/api/auth/session', handle((request, response) => {
      const userId = current(request);
      if (userId) return json(response, 200, this.describe(userId));
      if (this.options.testLogin && !request.header(NO_AUTO_SESSION_HEADER)) {
        const first = this.hooks.store.all<User>('users').find(user => accounts.isActive(user.id));
        if (first) {
          accounts.grantAdminIfNone(first.id);
          return signedIn(response, accounts.createSession(first.id), first.id);
        }
      }
      json(response, 200, this.anonymous());
    }));
    app.post('/api/auth/login', handle(async (request, response) => {
      const { userId, token } = await accounts.signIn(request.body?.email, request.body?.password);
      signedIn(response, token, userId);
    }));
    app.post('/api/auth/logout', handle((request, response) => {
      accounts.signOut(this.token(request));
      this.clearCookie(response);
      json(response, 200, this.anonymous());
    }));
    app.post('/api/auth/setup', handle(async (request, response) => {
      const body = request.body ?? {};
      const local = this.options.testLogin === true && this.hooks.store.all<User>('users').length === 0;
      const { userId, token } = await accounts.completeSetup(body.token, body, this.hooks.ensureSetupUser, !local);
      this.hooks.activity(userId, 'user', userId, '첫 관리자 설정');
      signedIn(response, token, userId);
    }));
    app.get('/api/auth/password-links/:token', handle((request, response) => json(response, 200, accounts.passwordLinkInfo(request.params.token))));
    app.post('/api/auth/password-links/:token', handle(async (request, response) => {
      const { userId, token } = await accounts.usePasswordLink(request.params.token, request.body?.password);
      signedIn(response, token, userId);
    }));
    app.post('/api/auth/password', handle(async (request, response) => {
      if (!this.sessionMode) throw new AccountError(400, '개발용 작업자 모드에서는 비밀번호를 바꿀 수 없습니다.');
      const userId = requireSignedIn(request);
      await accounts.changePassword(userId, request.body?.currentPassword, request.body?.password, this.token(request)!);
      json(response, 200, this.describe(userId));
    }));
    if (this.options.testLogin) {
      app.post('/api/auth/test-session', handle((request, response) => {
        const userId = request.body?.userId;
        if (typeof userId !== 'string' || !accounts.isActive(userId)) throw new AccountError(400, '활성 팀원을 지정해 주세요.');
        signedIn(response, accounts.createSession(userId), userId);
      }));
    }

    app.get('/api/workspace-members', handle((request, response) => { requireSignedIn(request); json(response, 200, accounts.members()); }));
    app.patch('/api/workspace-members/:userId', handle((request, response) => {
      const actorId = requireAdmin(request);
      const userId = String(request.params.userId);
      const body = request.body ?? {};
      if (Object.hasOwn(body, 'role') === Object.hasOwn(body, 'disabled')) throw new AccountError(400, '역할 또는 비활성화 중 하나를 바꿔 주세요.');
      const member = Object.hasOwn(body, 'role')
        ? accounts.setRole(userId, body.role, body.expectedVersion)
        : accounts.setDisabled(userId, body.disabled, body.expectedVersion, actorId);
      this.hooks.activity(actorId, 'user', userId, Object.hasOwn(body, 'role')
        ? `역할을 ${member.role === 'admin' ? '관리자' : '멤버'}로 변경` : member.disabledAt ? '팀원 비활성화' : '팀원 다시 활성화');
      json(response, 200, member);
    }));
    app.post('/api/workspace-members/:userId/password-link', handle((request, response) => {
      const actorId = requireAdmin(request);
      const userId = String(request.params.userId);
      const link = accounts.createPasswordLink(userId, actorId);
      this.hooks.activity(actorId, 'user', userId, '비밀번호 설정 링크 발급');
      json(response, 201, { userId, ...link } satisfies PasswordLink);
    }));
  }

  /** Collaboration upgrade: returns the session member, or a rejection status. */
  authorizeUpgrade(request: IncomingMessage, socket: Duplex): { status: 401 } | { actorId: string } | null {
    if (!this.sessionMode) return null;
    const session = this.session(request);
    if (!session) return this.options.testLogin && !this.token(request) ? null : { status: 401 };
    const sockets = this.sockets.get(session.tokenHash) ?? new Set<Duplex>();
    this.sockets.set(session.tokenHash, sockets);
    sockets.add(socket);
    socket.once('close', () => { sockets.delete(socket); if (!sockets.size) this.sockets.delete(session.tokenHash); });
    return { actorId: session.userId };
  }
}
