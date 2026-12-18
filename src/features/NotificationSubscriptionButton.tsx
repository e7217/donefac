'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellRing, RefreshCw } from 'lucide-react';
import { documentNotificationSpaceId } from '../../shared/types';
import type { FeatureProps, NotificationSubscriptionState, NotificationSubscriptionTarget } from '../../shared/types';
import { api } from '../lib/api';
import { ISSUE_SUBSCRIPTIONS_CHANGED } from '../lib/use-issue-subscriptions';
import { Button } from '@/src/components/ui/button';
import { cn } from '@/src/lib/utils';
import './notification-subscription.css';

type Props = Pick<FeatureProps, 'actorId' | 'notify'> & {
  targetType: NotificationSubscriptionTarget;
  targetId: string;
  /* Icon-only button for dense toolbars; the label stays as the accessible name and tooltip. */
  compact?: boolean;
};

export function NotificationSubscriptionButton(props: Props) {
  if (!props.actorId) return null;
  return <SubscriptionButton key={JSON.stringify([props.actorId, props.targetType, props.targetId])} {...props} />;
}

type SubscriptionTarget = Pick<FeatureProps, 'actorId' | 'notify'> & { targetType: NotificationSubscriptionTarget; targetId: string };

/* The subscription state and toggle, shared by the button and the document actions menu item.
   Changing the actor or target cancels any previous request and reloads the subscription. */
export function useNotificationSubscription({ actorId, targetType, targetId, notify }: SubscriptionTarget) {
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [writing, setWriting] = useState(false);
  const request = useRef<AbortController | null>(null);
  const path = `/notifications/subscriptions/${targetType}/${encodeURIComponent(targetId)}`;

  const load = useCallback(() => {
    if (request.current || !actorId) return;
    const controller = new AbortController();
    request.current = controller;
    void api<NotificationSubscriptionState>(path, {
      headers: { 'X-Actor-Id': actorId },
      signal: controller.signal,
    }).then(result => {
      if (!controller.signal.aborted) {
        setSubscribed(result.subscribed);
        setLoadFailed(false);
      }
    }, () => {
      if (!controller.signal.aborted) {
        setSubscribed(null);
        setLoadFailed(true);
      }
    }).finally(() => {
      if (request.current === controller) request.current = null;
    });
  }, [actorId, path]);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') load(); };
    const reset = () => {
      request.current?.abort();
      request.current = null;
      setSubscribed(null);
      setLoadFailed(false);
      setWriting(false);
      load();
    };
    // The issue toolbar can change projects without remounting.
    reset();
    window.addEventListener('focus', refresh);
    window.addEventListener('donefac:workspace-imported', reset);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request.current?.abort();
      request.current = null;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('donefac:workspace-imported', reset);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);

  async function toggle() {
    if (loadFailed) {
      setLoadFailed(false);
      load();
      return;
    }
    if (subscribed === null || writing || !actorId) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setWriting(true);
    let refresh = false;
    try {
      const result = await api<NotificationSubscriptionState>(path, {
        method: 'PUT',
        headers: { 'X-Actor-Id': actorId },
        body: JSON.stringify({ subscribed: !subscribed }),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setSubscribed(result.subscribed);
        if (targetType === 'issue') window.dispatchEvent(new Event(ISSUE_SUBSCRIPTIONS_CHANGED));
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setSubscribed(null);
        refresh = true;
        if (targetType === 'issue') window.dispatchEvent(new Event(ISSUE_SUBSCRIPTIONS_CHANGED));
        notify(error instanceof Error ? error.message : '구독 상태를 변경하지 못했습니다.', 'error');
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setWriting(false);
        if (refresh) load();
      }
    }
  }

  const targetNames: Record<NotificationSubscriptionTarget, string> = {
    issue: '업무',
    document: '문서',
    project: '프로젝트 업무',
    space: targetId === documentNotificationSpaceId(null) ? '팀 공통 문서' : '문서 공간',
  };
  const targetName = targetNames[targetType];
  const label = `${targetName} 구독${loadFailed ? ' 다시 불러오기' : subscribed ? ' 해제' : ''}`;
  const Icon = loadFailed ? RefreshCw : subscribed ? BellRing : Bell;
  const busy = writing || (subscribed === null && !loadFailed);
  return { subscribed, label, Icon, busy, toggle };
}

function SubscriptionButton({ compact, ...target }: Props) {
  const { subscribed, label, Icon, busy, toggle } = useNotificationSubscription(target);
  /* `notification-subscription-button` stays as a marker for the document tree's compact rules. */
  return <Button type="button" variant="ghost" size={compact ? 'icon' : 'default'}
    className={cn('notification-subscription-button', !compact && 'px-2 text-xs', subscribed && 'bg-brand-subtle text-brand-fg hover:bg-brand-subtle-hover hover:text-brand-fg')}
    disabled={busy} aria-label={label} aria-busy={busy} title={target.targetType === 'space' || compact ? label : undefined} onClick={() => void toggle()}>
    <Icon size={compact ? 16 : 14} aria-hidden="true" />{compact ? null : <> <span>{label}</span></>}
  </Button>;
}
