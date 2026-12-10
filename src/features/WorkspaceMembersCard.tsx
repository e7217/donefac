'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Copy, Ellipsis, Plus, Users } from 'lucide-react';
import type { FeatureProps, PasswordLink, User, WorkspaceMember } from '../../shared/types';
import { readableFill } from '../../shared/readable-color';
import { api, patch, post } from '../lib/api';
import { SettingsCard, SettingsCardHeading, SettingsCardTitle } from './settings-card';
import { Badge } from '@/src/components/ui/badge';
import { Button } from '@/src/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/src/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/src/components/ui/dropdown-menu';
import { Input } from '@/src/components/ui/input';

type Props = Pick<FeatureProps, 'data' | 'actorId' | 'refresh' | 'notify'> & {
  onEditEmail: (user: User, opener: HTMLButtonElement) => void;
};
type IssuedLink = { user: User; link: PasswordLink };

const passwordLinkUrl = (token: string) => `${location.origin}/#/password/${token}`;

/**
 * Workspace members with their sign-in state. Admins add members, hand out one-time
 * password links, change roles and disable accounts; other members see the list.
 */
export function WorkspaceMembersCard({ data, actorId, refresh, notify, onEditEmail }: Props) {
  const [members, setMembers] = useState<WorkspaceMember[] | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<IssuedLink | null>(null);
  const load = useCallback(async () => {
    try { setMembers(await api<WorkspaceMember[]>('/workspace-members')); }
    catch (error) { notify((error as Error).message, 'error'); }
  }, [notify]);
  useEffect(() => {
    let active = true;
    api<WorkspaceMember[]>('/workspace-members').then(next => { if (active) setMembers(next); }, error => { if (active) notify((error as Error).message, 'error'); });
    return () => { active = false; };
  }, [notify, data.users]);

  const byId = new Map(members?.map(member => [member.userId, member]));
  const admin = byId.get(actorId)?.role === 'admin';

  const issueLink = async (user: User) => {
    try { setIssued({ user, link: await post<PasswordLink>(`/workspace-members/${user.id}/password-link`, {}) }); await load(); }
    catch (error) { notify((error as Error).message, 'error'); }
  };
  const change = async (member: WorkspaceMember, body: { role: WorkspaceMember['role'] } | { disabled: boolean }, done: string) => {
    try { await patch(`/workspace-members/${member.userId}`, { ...body, expectedVersion: member.version }); notify(done); }
    catch (error) { notify((error as Error).message, 'error'); }
    finally { await load(); }
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const user = await post<User>('/users', { name, email, color: '#6785b5' });
      setName(''); setEmail('');
      await refresh();
      await issueLink(user);
      notify('팀원을 추가했습니다. 비밀번호 설정 링크를 전달해 주세요.');
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setBusy(false); }
  };

  return <SettingsCard>
    <SettingsCardHeading><SettingsCardTitle><Users size={19}/>팀원</SettingsCardTitle><Badge>{data.users.length}명</Badge></SettingsCardHeading>
    <p className="m-0 text-xs text-fg-tertiary">{admin
      ? '팀원은 각자의 이메일과 비밀번호로 로그인합니다. 팀원을 추가하면 만들어지는 비밀번호 설정 링크를 직접 전달해 주세요.'
      : '팀원은 각자의 이메일과 비밀번호로 로그인합니다. 팀원 추가와 역할 변경은 워크스페이스 관리자가 합니다.'}</p>
    <div className="my-5">{data.users.map(user => {
      const member = byId.get(user.id);
      const self = user.id === actorId;
      return <div className="team-row" key={user.id} data-disabled={member?.disabledAt ? 'true' : undefined}>
        <span className="avatar" style={{ background: readableFill(user.color) }}>{user.name.slice(0, 1)}</span>
        <strong className={member?.disabledAt ? 'text-fg-tertiary' : undefined}>{user.name}</strong><span>{user.email}</span>
        <span className="flex shrink-0 items-center gap-1">
          {member?.role === 'admin' && <Badge variant="brand">관리자</Badge>}
          {member && !member.activated && !member.disabledAt && <Badge variant="outline">활성화 전</Badge>}
          {member?.disabledAt && <Badge variant="outline">비활성</Badge>}
        </span>
        {(admin || self) && <Button type="button" variant="ghost" className="text-xs max-[680px]:ml-auto" onClick={event => onEditEmail(user, event.currentTarget)}>이메일 변경</Button>}
        {admin && member && <DropdownMenu>
          <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`${user.name} 팀원 동작`}><Ellipsis aria-hidden="true"/></Button></DropdownMenuTrigger>
          <DropdownMenuContent>
            {!member.disabledAt && <DropdownMenuItem onSelect={() => void issueLink(user)}>{member.activated ? '비밀번호 재설정 링크 만들기' : '비밀번호 설정 링크 만들기'}</DropdownMenuItem>}
            {!member.disabledAt && <DropdownMenuItem onSelect={() => void change(member, { role: member.role === 'admin' ? 'member' : 'admin' },
              member.role === 'admin' ? `${user.name} 님을 멤버로 바꿨습니다.` : `${user.name} 님을 관리자로 지정했습니다.`)}>
              {member.role === 'admin' ? '멤버로 변경' : '관리자로 지정'}</DropdownMenuItem>}
            {!self && <><DropdownMenuSeparator/>
              <DropdownMenuItem variant={member.disabledAt ? 'default' : 'destructive'} onSelect={() => {
                if (!member.disabledAt && !window.confirm(`${user.name} 님의 계정을 비활성화할까요? 로그인과 API 키가 바로 막히고, 기존 업무와 기록은 남습니다.`)) return;
                void change(member, { disabled: !member.disabledAt }, member.disabledAt ? `${user.name} 님을 다시 활성화했습니다.` : `${user.name} 님을 비활성화했습니다.`);
              }}>{member.disabledAt ? '다시 활성화' : '비활성화'}</DropdownMenuItem></>}
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>;
    })}</div>
    {admin && <form className="mt-5.5 flex items-center gap-2.5 max-[900px]:flex-wrap" onSubmit={add}>
      <Input className="min-[901px]:max-w-[150px]" aria-label="새 팀원 이름" placeholder="이름" value={name} onChange={e => setName(e.target.value)} required/>
      <Input type="email" aria-label="새 팀원 이메일" placeholder="이메일" value={email} onChange={e => setEmail(e.target.value)} required/>
      <Button disabled={busy} className="max-[900px]:ml-auto"><Plus size={16}/>팀원 추가</Button>
    </form>}
    {issued && <PasswordLinkDialog issued={issued} onClose={() => setIssued(null)} notify={notify}/>}
  </SettingsCard>;
}

function PasswordLinkDialog({ issued, onClose, notify }: { issued: IssuedLink; onClose: () => void; notify: FeatureProps['notify'] }) {
  const url = passwordLinkUrl(issued.link.token);
  const expires = new Date(issued.link.expiresAt).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); notify('링크를 복사했습니다.'); }
    catch { notify('링크를 복사하지 못했습니다. 입력칸의 주소를 직접 복사해 주세요.', 'error'); }
  };
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="w-[min(520px,calc(100%-32px))] max-w-none gap-4 p-6">
      <DialogTitle>{issued.user.name} 님의 비밀번호 설정 링크</DialogTitle>
      <DialogDescription>이 링크를 {issued.user.name} 님에게만 전달해 주세요. 한 번만 쓸 수 있고 {expires}까지 유효합니다. 창을 닫으면 다시 볼 수 없으며, 필요하면 새 링크를 만듭니다.</DialogDescription>
      <div className="flex items-center gap-2">
        <Input readOnly value={url} aria-label="비밀번호 설정 링크" onFocus={event => event.currentTarget.select()}/>
        <Button type="button" variant="outline" onClick={() => void copy()}><Copy size={16} aria-hidden="true"/>복사</Button>
      </div>
      <DialogFooter><Button onClick={onClose}>닫기</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
