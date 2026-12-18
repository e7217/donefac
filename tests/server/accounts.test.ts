import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { createApp } from '../../server/app.js';
import type { ApiKeyCreated, AuthSession, Issue, PasswordLink, PasswordLinkInfo, User, WorkspaceMember, WorkspaceSnapshot } from '../../shared/types.js';

const PASSWORD = 'synthetic-password-1';
type Options = Parameters<typeof createApp>[0];

async function fixture(options: Options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'donefac-accounts-test-'));
  const service = createApp({ dataDir: dir, outboundWorker: false, deadlineReminderWorker: false, recurringIssueWorker: false, ...options });
  const server = createServer(service.app);
  service.attachWebSocket(server);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No test server');
  const base = `http://127.0.0.1:${address.port}`;
  const call = async <T = unknown>(path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) => {
    const response = await fetch(base + path, {
      method: init.method ?? 'GET',
      headers: { 'Content-Type': 'application/json', ...(init.cookie ? { Cookie: init.cookie } : {}), ...init.headers },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const setCookie = response.headers.get('set-cookie');
    const cookie = setCookie ? setCookie.split(';')[0] : undefined;
    const text = await response.text();
    return { status: response.status, data: (text ? JSON.parse(text) : undefined) as T, cookie };
  };
  const setup = async (password = PASSWORD) => {
    const token = service.setupToken();
    assert.ok(token);
    const result = await call<AuthSession>('/api/auth/setup', { method: 'POST', body: { token, name: '합성 관리자', email: 'admin@example.test', password } });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.ok(result.cookie);
    return { cookie: result.cookie!, user: (result.data as Extract<AuthSession, { status: 'authenticated' }>).user };
  };
  /** Activates a seeded member through a password link and returns a signed-in cookie. */
  const activate = async (adminCookie: string, userId: string, password = PASSWORD) => {
    const link = await call<PasswordLink>(`/api/workspace-members/${userId}/password-link`, { method: 'POST', cookie: adminCookie, body: {} });
    assert.equal(link.status, 201, JSON.stringify(link.data));
    const used = await call<AuthSession>(`/api/auth/password-links/${link.data.token}`, { method: 'POST', body: { password } });
    assert.equal(used.status, 200, JSON.stringify(used.data));
    return used.cookie!;
  };
  return {
    dir, base, call, setup, activate, service,
    close: async (keepData = false) => {
      service.close(); server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (!keepData) rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('session mode requires sign-in for the browser API and offers first-administrator setup', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call('/api/health')).status, 200);
    const denied = await f.call<{ details: { reason: string } }>('/api/workspace');
    assert.equal(denied.status, 401);
    assert.equal(denied.data.details.reason, 'unauthenticated');
    assert.equal((await f.call('/api/workspace', { headers: { 'X-Actor-Id': 'user-min' } })).status, 401, 'a chosen actor is not a credential');
    assert.deepEqual((await f.call<AuthSession>('/api/auth/session')).data, { status: 'anonymous', setupRequired: true });

    const wrong = await f.call('/api/auth/setup', { method: 'POST', body: { token: 'x'.repeat(43), name: '누군가', email: 'someone@example.test', password: PASSWORD } });
    assert.equal(wrong.status, 403);
    const weak = await f.call('/api/auth/setup', { method: 'POST', body: { token: f.service.setupToken(), name: '합성', email: 'admin@example.test', password: 'test-7c' } });
    assert.equal(weak.status, 400);

    const { cookie, user } = await f.setup('test-8ch');
    assert.equal(f.service.setupToken(), null);
    const session = await f.call<AuthSession>('/api/auth/session', { cookie });
    assert.deepEqual(session.data, { status: 'authenticated', user, role: 'admin' });
    assert.equal((await f.call('/api/workspace', { cookie })).status, 200);
    const again = await f.call('/api/auth/setup', { method: 'POST', body: { token: 'x'.repeat(43), name: '두 번째', email: 'second@example.test', password: PASSWORD } });
    assert.equal(again.status, 403);
    assert.deepEqual((await f.call<AuthSession>('/api/auth/session')).data, { status: 'anonymous', setupRequired: false });

    const signedOut = await f.call('/api/auth/logout', { method: 'POST', cookie, body: {} });
    assert.equal(signedOut.status, 200);
    assert.equal((await f.call('/api/workspace', { cookie })).status, 401);
  } finally { await f.close(); }
});

test('setup claims an existing member with the same email instead of creating a duplicate', async () => {
  const f = await fixture();
  try {
    const token = f.service.setupToken();
    const result = await f.call<AuthSession>('/api/auth/setup', { method: 'POST', body: { token, name: '무시되는 이름', email: 'MINSU@example.test', password: PASSWORD } });
    assert.equal(result.status, 200);
    assert.equal((result.data as Extract<AuthSession, { status: 'authenticated' }>).user.id, 'user-min');
    const workspace = await f.call<WorkspaceSnapshot>('/api/workspace', { cookie: result.cookie });
    assert.equal(workspace.data.users.length, 4);
  } finally { await f.close(); }
});

test('the session decides the actor even when a header or body names another member', async () => {
  const f = await fixture();
  try {
    const { cookie, user } = await f.setup();
    const created = await f.call<Issue>('/api/issues', { method: 'POST', cookie, headers: { 'X-Actor-Id': 'user-seo' },
      body: { projectId: 'project-neo', title: '세션 작업자 확인', actorId: 'user-jun' } });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.reporterId, user.id);
    // Endpoints that accept exactly the fields they need still work for signed-in requests.
    const subscribed = await f.call<{ subscribed: boolean }>('/api/notifications/subscriptions/issue/issue-1', { method: 'PUT', cookie, body: { subscribed: true } });
    assert.equal(subscribed.status, 200, JSON.stringify(subscribed.data));
    assert.equal(subscribed.data.subscribed, true);
  } finally { await f.close(); }
});

test('password links activate members once and admins alone manage membership', async () => {
  const f = await fixture();
  try {
    const admin = await f.setup();
    const link = await f.call<PasswordLink>('/api/workspace-members/user-seo/password-link', { method: 'POST', cookie: admin.cookie, body: {} });
    assert.equal(link.status, 201);
    assert.match(link.data.token, /^[A-Za-z0-9_-]{43}$/);
    const info = await f.call<PasswordLinkInfo>(`/api/auth/password-links/${link.data.token}`);
    assert.deepEqual({ ...info.data, expiresAt: undefined }, { name: '이서연', email: 'seoyeon@example.test', activated: false, expiresAt: undefined });
    assert.equal((await f.call(`/api/auth/password-links/${link.data.token}`, { method: 'POST', body: { password: 'test-7c' } })).status, 400);
    const used = await f.call<AuthSession>(`/api/auth/password-links/${link.data.token}`, { method: 'POST', body: { password: 'test-8ch' } });
    assert.equal(used.status, 200);
    assert.equal((await f.call(`/api/auth/password-links/${link.data.token}`, { method: 'POST', body: { password: PASSWORD } })).status, 404, 'links are single use');
    const member = used.cookie!;
    assert.equal((await f.call<AuthSession>('/api/auth/session', { cookie: member })).data.status, 'authenticated');

    const members = await f.call<WorkspaceMember[]>('/api/workspace-members', { cookie: member });
    assert.equal(members.status, 200);
    assert.deepEqual(members.data.find(entry => entry.userId === 'user-seo')?.activated, true);
    assert.equal((await f.call('/api/users', { method: 'POST', cookie: member, body: { name: '새 팀원', email: 'new@example.test' } })).status, 403);
    assert.equal((await f.call('/api/workspace-members/user-jun/password-link', { method: 'POST', cookie: member, body: {} })).status, 403);
    assert.equal((await f.call('/api/export', { cookie: member })).status, 403);
    assert.equal((await f.call('/api/integrations/gitlab', { method: 'PATCH', cookie: member, body: {} })).status, 403);
    assert.equal((await f.call('/api/users/user-jun', { method: 'PATCH', cookie: member, body: { name: '바꾼 이름' } })).status, 403);
    const self = await f.call<User>('/api/users/user-seo', { method: 'PATCH', cookie: member, body: { name: '이서연(합성)' } });
    assert.equal(self.status, 200);
    assert.equal(self.data.name, '이서연(합성)');

    const added = await f.call<User>('/api/users', { method: 'POST', cookie: admin.cookie, body: { name: '새 팀원', email: 'new@example.test' } });
    assert.equal(added.status, 201);
    const promoted = await f.call<WorkspaceMember>('/api/workspace-members/user-seo', { method: 'PATCH', cookie: admin.cookie, body: { role: 'admin', expectedVersion: 0 } });
    assert.equal(promoted.status, 200);
    assert.equal(promoted.data.role, 'admin');
    const stale = await f.call<{ details: { reason: string } }>('/api/workspace-members/user-seo', { method: 'PATCH', cookie: admin.cookie, body: { role: 'member', expectedVersion: 0 } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.details.reason, 'member_changed');
    assert.equal((await f.call('/api/export', { cookie: member })).status, 200, 'the new role applies to the existing session');
  } finally { await f.close(); }
});

test('the last administrator cannot be demoted or disabled, and members cannot disable themselves', async () => {
  const f = await fixture();
  try {
    const admin = await f.setup();
    const demote = await f.call<{ details: { reason: string } }>(`/api/workspace-members/${admin.user.id}`, { method: 'PATCH', cookie: admin.cookie, body: { role: 'member', expectedVersion: 1 } });
    assert.equal(demote.status, 409);
    assert.equal(demote.data.details.reason, 'last_admin');
    const self = await f.call<{ details: { reason: string } }>(`/api/workspace-members/${admin.user.id}`, { method: 'PATCH', cookie: admin.cookie, body: { disabled: true, expectedVersion: 1 } });
    assert.equal(self.status, 409);
  } finally { await f.close(); }
});

test('disabling a member ends their sessions, API keys and collaboration sockets', async () => {
  const f = await fixture();
  try {
    const admin = await f.setup();
    const member = await f.activate(admin.cookie, 'user-jun');
    const key = await f.call<ApiKeyCreated>('/api/api-keys', { method: 'POST', cookie: member, body: { name: '합성 키', access: 'read', projectIds: null, expiresAt: null } });
    assert.equal(key.status, 201, JSON.stringify(key.data));
    const bearer = { Authorization: `Bearer ${key.data.token}` };
    assert.equal((await f.call('/api/v1/issues?projectId=project-neo', { headers: bearer })).status, 200);

    const socket = new WebSocket(`${f.base.replace('http', 'ws')}/api/collaboration?documentId=missing&actorId=user-min`, { headers: { Cookie: member } });
    const status = await new Promise<number>(resolve => socket.on('error', () => {}).once('unexpected-response', (request, response) => { resolve(response.statusCode ?? 0); response.destroy(); request.destroy(); }));
    assert.equal(status, 400, 'a signed-in upgrade reaches document validation');

    const disabled = await f.call<WorkspaceMember>('/api/workspace-members/user-jun', { method: 'PATCH', cookie: admin.cookie, body: { disabled: true, expectedVersion: 0 } });
    assert.equal(disabled.status, 200);
    assert.ok(disabled.data.disabledAt);
    assert.equal((await f.call('/api/workspace', { cookie: member })).status, 401);
    assert.equal((await f.call('/api/v1/issues?projectId=project-neo', { headers: bearer })).status, 401);
    const login = await f.call('/api/auth/login', { method: 'POST', body: { email: 'junho@example.test', password: PASSWORD } });
    assert.equal(login.status, 403);
    assert.equal((await f.call('/api/workspace-members/user-jun/password-link', { method: 'POST', cookie: admin.cookie, body: {} })).status, 409);
  } finally { await f.close(); }
});

test('collaboration upgrades need a session in session mode', async () => {
  const f = await fixture();
  try {
    const socket = new WebSocket(`${f.base.replace('http', 'ws')}/api/collaboration?documentId=missing&actorId=user-min`);
    const status = await new Promise<number>(resolve => socket.on('error', () => {}).once('unexpected-response', (request, response) => { resolve(response.statusCode ?? 0); response.destroy(); request.destroy(); }));
    assert.equal(status, 401);
  } finally { await f.close(); }
});

test('sign-in rejects wrong passwords, slows repeated failures and password changes end other sessions', async () => {
  const f = await fixture();
  try {
    const admin = await f.setup();
    await f.activate(admin.cookie, 'user-yun');
    const wrong = await f.call('/api/auth/login', { method: 'POST', body: { email: 'yunji@example.test', password: 'not-the-password' } });
    assert.equal(wrong.status, 401);
    const unknown = await f.call('/api/auth/login', { method: 'POST', body: { email: 'nobody@example.test', password: PASSWORD } });
    assert.equal(unknown.status, 401);
    const first = await f.call('/api/auth/login', { method: 'POST', body: { email: 'YUNJI@example.test', password: PASSWORD } });
    assert.equal(first.status, 200);
    const second = await f.call('/api/auth/login', { method: 'POST', body: { email: 'yunji@example.test', password: PASSWORD } });
    assert.equal(second.status, 200);

    const changePassword = (password: string) => f.call('/api/auth/password', {
      method: 'POST', cookie: first.cookie, body: { currentPassword: PASSWORD, password },
    });
    assert.equal((await changePassword('test-7c')).status, 400);
    const changed = await changePassword('test-8ch');
    assert.equal(changed.status, 200);
    assert.equal((await f.call('/api/workspace', { cookie: first.cookie })).status, 200);
    assert.equal((await f.call('/api/workspace', { cookie: second.cookie })).status, 401);

    for (let attempt = 0; attempt < 5; attempt++) {
      await f.call('/api/auth/login', { method: 'POST', body: { email: 'minsu@example.test', password: 'wrong-password-x' } });
    }
    const throttled = await f.call('/api/auth/login', { method: 'POST', body: { email: 'minsu@example.test', password: 'wrong-password-x' } });
    assert.equal(throttled.status, 429);
  } finally { await f.close(); }
});

test('sessions survive a restart of the server', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'donefac-accounts-restart-'));
  try {
    const first = await fixture({ dataDir: dir });
    const { cookie } = await first.setup();
    await first.close(true);
    const again = createApp({ dataDir: dir, outboundWorker: false, deadlineReminderWorker: false, recurringIssueWorker: false });
    const server = again.app.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('No test server');
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/workspace`, { headers: { Cookie: cookie } });
      assert.equal(response.status, 200);
    } finally { again.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the browser test server signs pages in automatically and keeps trusted fixtures working', async () => {
  const f = await fixture({ testLogin: true });
  try {
    const auto = await f.call<AuthSession>('/api/auth/session');
    assert.equal(auto.status, 200);
    assert.equal(auto.data.status, 'authenticated');
    assert.equal((auto.data as Extract<AuthSession, { status: 'authenticated' }>).role, 'admin', 'the first member administers the test workspace');
    const anonymous = await f.call<AuthSession>('/api/auth/session', { headers: { 'X-Donefac-Test-No-Auto-Session': '1' } });
    assert.equal(anonymous.data.status, 'anonymous');
    assert.equal((await f.call('/api/workspace')).status, 200, 'requests without a cookie keep the trusted header behaviour');
    const switched = await f.call<AuthSession>('/api/auth/test-session', { method: 'POST', body: { userId: 'user-seo' } });
    assert.equal((switched.data as Extract<AuthSession, { status: 'authenticated' }>).user.id, 'user-seo');
    assert.equal((await f.call('/api/workspace', { cookie: 'donefac-session=' + 'x'.repeat(43) })).status, 401, 'an invalid cookie is not trusted');
  } finally { await f.close(); }
});

test('a loopback server with no members creates the first administrator without a setup link', async () => {
  const f = await fixture({ testLogin: true, seed: false });
  try {
    assert.deepEqual((await f.call<AuthSession>('/api/auth/session')).data, { status: 'anonymous', setupRequired: true, localSetup: true });
    const created = await f.call<AuthSession>('/api/auth/setup', { method: 'POST', body: { name: '로컬 관리자', email: 'local@example.test', password: PASSWORD } });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    assert.equal((created.data as Extract<AuthSession, { status: 'authenticated' }>).role, 'admin');
    assert.equal(f.service.setupToken(), null);
  } finally { await f.close(); }
});

test('trusted-header mode keeps the legacy actor header and exposes no test sign-in', async () => {
  const f = await fixture({ identity: 'trusted-header' });
  try {
    assert.equal((await f.call('/api/workspace')).status, 200);
    assert.equal((await f.call('/api/auth/test-session', { method: 'POST', body: { userId: 'user-seo' } })).status, 404);
    const session = await f.call<AuthSession>('/api/auth/session', { headers: { 'X-Actor-Id': 'user-seo' } });
    assert.equal(session.data.status, 'authenticated');
    assert.equal(f.service.setupToken(), null);
  } finally { await f.close(); }
});
