'use client';

import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { KeyRound, LogOut, RefreshCw } from 'lucide-react';
import { PASSWORD_MIN_LENGTH, type AuthSession, type PasswordLinkInfo, type User, type WorkspaceRole } from '../../shared/types';
import { readableFill } from '../../shared/readable-color';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/src/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/src/components/ui/dropdown-menu';
import { Input } from '@/src/components/ui/input';
import { Label } from '@/src/components/ui/label';

export type SignedInSession = Extract<AuthSession, { status: 'authenticated' }>;
export const UNAUTHENTICATED_EVENT = 'donefac:unauthenticated';

class AuthRequestError extends Error {}
async function authRequest<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/auth${path}`, body === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new AuthRequestError(typeof data.error === 'string' ? data.error : '요청을 처리하지 못했습니다.');
  return data as T;
}

let fetchWatched = false;
/** Reports any browser API response that lost its sign-in, without unmounting unsaved work. */
function watchSessionExpiry() {
  if (fetchWatched || typeof window === 'undefined') return;
  fetchWatched = true;
  const original = window.fetch.bind(window);
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const response = await original(...args);
    if (response.status === 401) {
      const input = args[0];
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
      if (url.origin === location.origin && url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/auth/') && !url.pathname.startsWith('/api/v1/')) {
        window.dispatchEvent(new Event(UNAUTHENTICATED_EVENT));
      }
    }
    return response;
  };
}

type Screen = { kind: 'setup'; token: string } | { kind: 'password'; token: string } | null;
const hashListeners = new Set<() => void>();
function subscribeHash(listener: () => void) {
  hashListeners.add(listener);
  window.addEventListener('hashchange', listener);
  return () => { hashListeners.delete(listener); window.removeEventListener('hashchange', listener); };
}
function linkScreen(hash: string): Screen {
  const match = /^#\/(setup|password)\/([A-Za-z0-9_-]{43})$/.exec(hash);
  return match ? { kind: match[1] as 'setup' | 'password', token: match[2] } : null;
}
function leaveLinkScreen() {
  history.replaceState(null, '', `${location.pathname}${location.search}#/`);
  for (const listener of hashListeners) listener();
}

/**
 * Shows the sign-in, first-administrator and password-link screens, and renders the
 * workspace for the signed-in member. When a session ends during work, a sign-in
 * dialog opens over the workspace so open drafts stay on screen.
 */
export function AuthGate({ children }: { children: (session: SignedInSession, signOut: () => void) => ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [failure, setFailure] = useState('');
  // The server render has no hash; reading it through the store keeps hydration consistent.
  const screen = linkScreen(useSyncExternalStore(subscribeHash, () => location.hash, () => ''));
  const [expired, setExpired] = useState(false);

  const load = useCallback(async () => {
    try { setSession(await authRequest<AuthSession>('/session')); setFailure(''); }
    catch (error) { setFailure((error as Error).message); }
  }, []);
  useEffect(() => {
    watchSessionExpiry();
    let active = true;
    authRequest<AuthSession>('/session').then(next => { if (active) setSession(next); }, error => { if (active) setFailure((error as Error).message); });
    const onExpired = () => setExpired(true);
    window.addEventListener(UNAUTHENTICATED_EVENT, onExpired);
    return () => { active = false; window.removeEventListener(UNAUTHENTICATED_EVENT, onExpired); };
  }, []);

  // Signing in keeps the address the member opened; only one-time link addresses are cleared.
  const signedIn = (next: AuthSession) => { if (linkScreen(location.hash)) leaveLinkScreen(); setSession(next); };
  const signOut = useCallback(async () => {
    try { await authRequest('/logout', {}); } catch { /* the session may already be gone */ }
    location.reload();
  }, []);

  if (screen?.kind === 'setup') return <SetupScreen token={screen.token} onSignedIn={signedIn}/>;
  if (screen?.kind === 'password') return <PasswordLinkScreen token={screen.token} onSignedIn={signedIn}/>;
  if (!session) return <AuthShell title="Donefac">
    <p className="text-sm text-fg-secondary" role={failure ? 'alert' : 'status'}>{failure || '로그인 상태를 확인하는 중입니다.'}</p>
    {failure && <Button className="mt-4 w-full" onClick={() => void load()}>다시 시도</Button>}
  </AuthShell>;
  if (session.status !== 'authenticated') return session.localSetup
    ? <SetupScreen token={null} onSignedIn={signedIn}/>
    : <LoginScreen setupRequired={session.setupRequired} onSignedIn={signedIn}/>;
  return <>
    {children(session, () => void signOut())}
    <ReauthDialog open={expired} email={session.user.email} onSignedIn={next => {
      setExpired(false);
      if (next.status !== 'authenticated' || next.user.id !== session.user.id) location.reload();
    }}/>
  </>;
}

function AuthShell({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <main className="flex min-h-dvh items-center justify-center bg-canvas px-4 py-10">
    <Card className="w-full max-w-[400px] gap-0 p-7 max-[480px]:p-5">
      <div className="mb-5 flex items-center gap-2.5">
        {/* eslint-disable-next-line @next/next/no-img-element -- static logo, also served by the pilot bundle */}
        <img src="/donefac.svg" alt="" className="size-7" aria-hidden="true"/>
        <span className="text-sm font-semibold text-fg-secondary">Donefac</span>
      </div>
      <h1 className="text-xl font-semibold text-fg-primary">{title}</h1>
      {description && <p className="mt-1.5 text-sm text-fg-secondary">{description}</p>}
      <div className="mt-5">{children}</div>
    </Card>
  </main>;
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return <div className="grid gap-1.5"><Label htmlFor={id}>{label}</Label>{children}</div>;
}
function FormError({ message }: { message: string }) {
  return message ? <p className="text-sm text-danger-fg" role="alert">{message}</p> : null;
}
function usePending() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await action(); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  };
  return { busy, error, setError, run };
}

function LoginForm({ initialEmail = '', onSignedIn, submitLabel = '로그인' }: { initialEmail?: string; onSignedIn: (session: AuthSession) => void; submitLabel?: string }) {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const { busy, error, run } = usePending();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => onSignedIn(await authRequest<AuthSession>('/login', { email, password })));
  };
  return <form className="grid gap-4" onSubmit={submit}>
    <Field id="login-email" label="이메일"><Input id="login-email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required autoFocus={!initialEmail}/></Field>
    <Field id="login-password" label="비밀번호"><Input id="login-password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required autoFocus={Boolean(initialEmail)}/></Field>
    <FormError message={error}/>
    <Button type="submit" disabled={busy} className="w-full">{busy ? '확인하는 중…' : submitLabel}</Button>
  </form>;
}

function LoginScreen({ setupRequired, onSignedIn }: { setupRequired: boolean; onSignedIn: (session: AuthSession) => void }) {
  const [existingAccount, setExistingAccount] = useState(false);
  const { busy, error, run } = usePending();
  if (setupRequired && !existingAccount) {
    return <AuthShell title="첫 관리자 설정이 필요합니다" description="관리자가 워크스페이스를 설정하면 팀원이 로그인할 수 있습니다.">
      <div className="flex items-start gap-3 rounded-lg bg-surface-2 p-4">
        <KeyRound className="mt-0.5 size-4 shrink-0 text-brand-fg" aria-hidden="true"/>
        <div><strong>서버를 실행한 분인가요?</strong>
          <p className="mt-1 text-sm text-fg-secondary">서버 로그에서 첫 관리자 설정 링크를 열고 계정을 만들어 주세요.</p>
        </div>
      </div>
      <p className="my-4 text-sm text-fg-secondary">팀원이라면 관리자에게 비밀번호 설정 링크를 요청하세요.</p>
      <FormError message={error}/>
      <Button className="mt-2 min-h-11 w-full" disabled={busy} onClick={() => void run(async () => {
        const next = await authRequest<AuthSession>('/session');
        if (next.status !== 'authenticated' && next.setupRequired) throw new Error('아직 첫 관리자 설정이 끝나지 않았습니다.');
        onSignedIn(next);
      })}><RefreshCw aria-hidden="true"/>{busy ? '확인하는 중…' : '설정 완료 확인'}</Button>
      <Button variant="ghost" className="mt-2 w-full" onClick={() => setExistingAccount(true)}>기존 계정으로 로그인</Button>
    </AuthShell>;
  }
  return <AuthShell title="로그인" description="팀 워크스페이스 계정으로 로그인하세요.">
    {setupRequired && <Button variant="ghost" className="mb-3" onClick={() => setExistingAccount(false)}>첫 관리자 설정 안내</Button>}
    <LoginForm onSignedIn={onSignedIn}/>
    <p className="mt-4 text-xs text-fg-tertiary">비밀번호를 잊었으면 워크스페이스 관리자에게 비밀번호 설정 링크를 요청하세요.</p>
  </AuthShell>;
}

function NewPasswordFields({ password, confirm, onPassword, onConfirm }: { password: string; confirm: string; onPassword: (value: string) => void; onConfirm: (value: string) => void }) {
  return <>
    <Field id="new-password" label={`새 비밀번호 (${PASSWORD_MIN_LENGTH}자 이상)`}><Input id="new-password" type="password" autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} value={password} onChange={e => onPassword(e.target.value)} required/></Field>
    <Field id="new-password-confirm" label="새 비밀번호 확인"><Input id="new-password-confirm" type="password" autoComplete="new-password" value={confirm} onChange={e => onConfirm(e.target.value)} required/></Field>
  </>;
}
const mismatch = (password: string, confirm: string) => password !== confirm ? '두 비밀번호가 같지 않습니다.' : '';

function SetupScreen({ token, onSignedIn }: { token: string | null; onSignedIn: (session: AuthSession) => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, error, setError, run } = usePending();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const problem = mismatch(password, confirm);
    if (problem) return setError(problem);
    void run(async () => onSignedIn(await authRequest<AuthSession>('/setup', { ...(token ? { token } : {}), name, email, password })));
  };
  return <AuthShell title="첫 관리자 설정" description="워크스페이스를 관리할 계정을 만듭니다. 이미 등록된 팀원의 이메일을 쓰면 그 팀원이 관리자가 됩니다.">
    <form className="grid gap-4" onSubmit={submit}>
      <Field id="setup-name" label="이름"><Input id="setup-name" autoComplete="name" value={name} onChange={e => setName(e.target.value)} required autoFocus/></Field>
      <Field id="setup-email" label="이메일"><Input id="setup-email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required/></Field>
      <NewPasswordFields password={password} confirm={confirm} onPassword={setPassword} onConfirm={setConfirm}/>
      <FormError message={error}/>
      <Button type="submit" disabled={busy} className="w-full">{busy ? '설정하는 중…' : '관리자 계정 만들기'}</Button>
    </form>
  </AuthShell>;
}

function PasswordLinkScreen({ token, onSignedIn }: { token: string; onSignedIn: (session: AuthSession) => void }) {
  const [info, setInfo] = useState<PasswordLinkInfo | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, error, setError, run } = usePending();
  useEffect(() => {
    authRequest<PasswordLinkInfo>(`/password-links/${token}`).then(setInfo, cause => setError((cause as Error).message));
  }, [token, setError]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const problem = mismatch(password, confirm);
    if (problem) return setError(problem);
    void run(async () => onSignedIn(await authRequest<AuthSession>(`/password-links/${token}`, { password })));
  };
  if (!info) return <AuthShell title="비밀번호 설정">
    {error ? <><FormError message={error}/><Button className="mt-4 w-full" variant="outline" onClick={() => { leaveLinkScreen(); location.reload(); }}>로그인 화면으로</Button></>
      : <p className="text-sm text-fg-secondary" role="status">링크를 확인하는 중입니다.</p>}
  </AuthShell>;
  return <AuthShell title={info.activated ? '비밀번호 재설정' : '계정 활성화'} description={`${info.name} (${info.email}) 계정의 비밀번호를 정합니다. 이 링크는 한 번만 쓸 수 있습니다.`}>
    <form className="grid gap-4" onSubmit={submit}>
      <input type="email" autoComplete="username" value={info.email} readOnly hidden/>
      <NewPasswordFields password={password} confirm={confirm} onPassword={setPassword} onConfirm={setConfirm}/>
      <FormError message={error}/>
      <Button type="submit" disabled={busy} className="w-full">{busy ? '저장하는 중…' : '비밀번호 저장하고 로그인'}</Button>
    </form>
  </AuthShell>;
}

function ReauthDialog({ open, email, onSignedIn }: { open: boolean; email: string; onSignedIn: (session: AuthSession) => void }) {
  return <Dialog open={open}>
    <DialogContent showCloseButton={false} className="w-[min(400px,calc(100%-32px))] max-w-none gap-4 p-6" onEscapeKeyDown={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()}>
      <DialogTitle>다시 로그인해 주세요</DialogTitle>
      <DialogDescription>로그인이 만료되었습니다. 화면의 작성 중인 내용은 그대로 남아 있습니다.</DialogDescription>
      {open && <LoginForm initialEmail={email} onSignedIn={onSignedIn} submitLabel="다시 로그인"/>}
    </DialogContent>
  </Dialog>;
}

/** The current member in the sidebar footer: password change and sign-out. */
export function AccountMenu({ user, role, compact = false, onSignOut }: { user: User; role: WorkspaceRole; compact?: boolean; onSignOut: () => void }) {
  const [changing, setChanging] = useState(false);
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 min-w-0 max-w-full justify-start gap-1.5 px-1.5" aria-label={`계정 메뉴: ${user.name}`}>
          <span className="avatar" style={{ background: readableFill(user.color) }} aria-hidden="true">{user.name.slice(0, 1)}</span>
          {!compact && <span className="min-w-0 truncate text-sm">{user.name}</span>}
          {!compact && role === 'admin' && <span className="shrink-0 text-2xs text-fg-tertiary">관리자</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[220px]">
        <div className="px-2 py-1.5 text-xs text-fg-tertiary"><div className="truncate font-medium text-fg-secondary">{user.name}</div><div className="truncate">{user.email}</div></div>
        <DropdownMenuItem onSelect={() => setChanging(true)}><KeyRound aria-hidden="true"/>비밀번호 변경</DropdownMenuItem>
        <DropdownMenuItem onSelect={onSignOut}><LogOut aria-hidden="true"/>로그아웃</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {changing && <PasswordChangeDialog onClose={() => setChanging(false)}/>}
  </>;
}

function PasswordChangeDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, setError, run } = usePending();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const problem = mismatch(password, confirm);
    if (problem) return setError(problem);
    void run(async () => { await authRequest('/password', { currentPassword: current, password }); setDone(true); });
  };
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="w-[min(420px,calc(100%-32px))] max-w-none gap-4 p-6">
      <DialogTitle>비밀번호 변경</DialogTitle>
      {done ? <>
        <DialogDescription>비밀번호를 바꿨습니다. 다른 브라우저의 로그인은 종료되었습니다.</DialogDescription>
        <DialogFooter><Button onClick={onClose}>닫기</Button></DialogFooter>
      </> : <form className="grid gap-4" onSubmit={submit}>
        <DialogDescription>바꾸면 이 브라우저를 제외한 다른 로그인은 모두 종료됩니다.</DialogDescription>
        <Field id="current-password" label="현재 비밀번호"><Input id="current-password" type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} required autoFocus/></Field>
        <NewPasswordFields password={password} confirm={confirm} onPassword={setPassword} onConfirm={setConfirm}/>
        <FormError message={error}/>
        <DialogFooter><Button type="button" variant="outline" onClick={onClose}>취소</Button><Button type="submit" disabled={busy}>{busy ? '저장하는 중…' : '비밀번호 변경'}</Button></DialogFooter>
      </form>}
    </DialogContent>
  </Dialog>;
}
