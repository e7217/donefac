'use client';

import type { KeyboardEvent } from 'react';
import { ArrowLeftRight, FileText, Link2, ListTree, Paperclip, type LucideIcon } from 'lucide-react';
import { Button } from '@/src/components/ui/button';

export type IssueAction = 'child' | 'relation' | 'dependency' | 'document' | 'attachment';

const ACTIONS: readonly { action: IssueAction; label: string; icon: LucideIcon }[] = [
  { action: 'child', label: '하위 업무 추가', icon: ListTree },
  { action: 'relation', label: '업무 관계 추가', icon: ArrowLeftRight },
  { action: 'dependency', label: '의존성 추가', icon: Link2 },
  { action: 'document', label: '문서 연결', icon: FileText },
  { action: 'attachment', label: '첨부', icon: Paperclip },
];

/** Moves focus between the buttons with the arrow keys, as a toolbar does. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (!buttons.length) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next].focus();
}

/** One row of buttons under the issue body; each starts the add flow of its related section. */
export function IssueActionBar({ onAction, disabled = false }: { onAction(action: IssueAction): void; disabled?: boolean }) {
  return <div role="toolbar" aria-label="업무 기능" className="mt-4 flex flex-wrap items-center gap-2" onKeyDown={moveFocus}>
    {ACTIONS.map(({ action, label, icon: Icon }) => <Button key={action} type="button" variant="outline" size="sm" disabled={disabled}
      onClick={() => onAction(action)}><Icon aria-hidden="true" />{label}</Button>)}
  </div>;
}
