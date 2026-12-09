'use client';

import { Fragment, useRef, type ReactNode, type RefObject } from 'react';
import { Ellipsis, House, LoaderCircle } from 'lucide-react';
import type { DocPage, DocumentSpaceHome, FeatureProps } from '../../shared/types';
import { useNotificationSubscription } from './NotificationSubscriptionButton';
import { useDocumentSpaceHome } from './document-space-home';
import { Button } from '@/src/components/ui/button';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/src/components/ui/dropdown-menu';

export type DocumentMenuAction = {
  label: string;
  icon: ReactNode;
  /* Runs after the menu has closed and focus is back on the trigger, so dialogs remember the trigger as their opener. */
  run: (trigger: HTMLButtonElement) => void;
  disabled?: boolean;
};

type Props = Pick<FeatureProps, 'actorId' | 'notify' | 'refresh'> & {
  triggerRef: RefObject<HTMLButtonElement | null>;
  document: DocPage;
  /* Shown only while editing: reading mode has no space home or subscription change. */
  editing: boolean;
  spaceHome?: DocumentSpaceHome;
  restoreGeneration?: string;
  busy: boolean;
  /* Groups of actions, split by separators. The first group is the subscription, `lead`, the space home and `afterHome`. */
  groups: { lead: DocumentMenuAction[]; afterHome: DocumentMenuAction[]; rest: DocumentMenuAction[][] };
  toolbar?: { shown: boolean; onChange: (shown: boolean) => void };
  fullWidth?: { on: boolean; onChange: (on: boolean) => void };
  footer: string[];
};

/* The document header's "⋯" menu, like Docmost's page menu: the actions people rarely need live here instead of the header. */
export function DocumentActionsMenu({ triggerRef, document, editing, spaceHome, restoreGeneration, busy, groups, toolbar, fullWidth, footer, actorId, notify, refresh }: Props) {
  const pending = useRef<((trigger: HTMLButtonElement) => void) | null>(null);
  const subscription = useNotificationSubscription({ actorId, notify, targetType: 'document', targetId: document.id });
  const home = useDocumentSpaceHome({ document, home: spaceHome, restoreGeneration, refresh, notify, disabled: busy });
  const SubscriptionIcon = subscription.Icon;
  const item = (action: DocumentMenuAction) => <DropdownMenuItem key={action.label} disabled={action.disabled} onSelect={() => { pending.current = action.run; }}>
    {action.icon}{action.label}
  </DropdownMenuItem>;
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button ref={triggerRef} type="button" variant="ghost" size="icon" aria-label="문서 메뉴" title="문서 메뉴"><Ellipsis aria-hidden="true" /></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-64 max-h-[min(80vh,640px,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto" onCloseAutoFocus={event => {
      const action = pending.current;
      pending.current = null;
      const trigger = triggerRef.current;
      if (!action || !trigger) return;
      event.preventDefault();
      trigger.focus({ preventScroll: true });
      action(trigger);
    }}>
      {editing && actorId && <DropdownMenuItem disabled={subscription.busy} onSelect={() => { pending.current = () => void subscription.toggle(); }}>
        <SubscriptionIcon aria-hidden="true" />{subscription.label}
      </DropdownMenuItem>}
      {groups.lead.map(item)}
      {editing && <DropdownMenuItem disabled={home.disabled} aria-busy={home.busy} onSelect={() => { pending.current = () => void home.save(); }}>
        {home.busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <House aria-hidden="true" />}{home.label}
      </DropdownMenuItem>}
      {groups.afterHome.map(item)}
      {groups.rest.filter(group => group.length).map((group, index) => <Fragment key={index}>
        <DropdownMenuSeparator />
        {group.map(item)}
      </Fragment>)}
      {(toolbar || fullWidth) && <DropdownMenuSeparator />}
      {fullWidth && <DropdownMenuCheckboxItem checked={fullWidth.on} onCheckedChange={checked => fullWidth.onChange(checked === true)}>전체 너비</DropdownMenuCheckboxItem>}
      {toolbar && <DropdownMenuCheckboxItem checked={toolbar.shown} onCheckedChange={checked => toolbar.onChange(checked === true)}>고정 도구 모음</DropdownMenuCheckboxItem>}
      {footer.length > 0 && <>
        <DropdownMenuSeparator />
        <div className="grid gap-0.5 px-2 py-1.5 text-xs text-fg-tertiary" data-docs-menu-footer="">{footer.map(line => <span key={line}>{line}</span>)}</div>
      </>}
    </DropdownMenuContent>
  </DropdownMenu>;
}
