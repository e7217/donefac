'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { AUTOMATION_TRIGGER_LABELS } from '../../shared/automation';
import { GITLAB_WEBHOOK_TRACKED_EVENTS, type GitlabSettings, type GitlabWebhookDelivery, type GitlabWebhookStatus } from '../../shared/types';
import { api } from '../lib/api';
import { Button } from '@/src/components/ui/button';
import { cn } from '@/src/lib/utils';
import { cardHeading, cardPadding, cardSurface, cardTitle, errorText, pill, pillTone } from './gitlab-ui-classes';

export const gitlabWebhookEventLabels: Record<GitlabWebhookDelivery['event'], string> = {
  push: 'Push',
  tag_push: 'Tag Push',
  merge_request: 'Merge Request',
  pipeline: 'Pipeline',
  deployment: '배포 이벤트',
  other: '기타',
};
export const gitlabWebhookAuthenticationLabels: Record<GitlabWebhookDelivery['authentication'], string> = {
  'secret-token': 'Secret Token',
  'signing-token': 'Signing Token',
};

type ReceiptState = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; status: GitlabWebhookStatus };

function deliveryResult(delivery: GitlabWebhookDelivery) {
  if (delivery.event === 'deployment') {
    return delivery.duplicate ? '중복 전송' : delivery.deploymentUpdated ? '배포 기록 반영' : '배포 상태 변경 없음';
  }
  return `업무 연결 ${delivery.linked}건 · 자동화 기록 ${delivery.automationRuns}건${delivery.duplicate ? ' · 중복 전송' : ''}`;
}

export function GitlabWebhookAutomationResult({ delivery }: { delivery: GitlabWebhookDelivery }) {
  const summary = delivery.stateAutomation;
  if (!summary) return null;
  if (summary.result === 'not_evaluated') return <p>이 수신에서는 상태 변경 규칙을 평가하지 않았습니다.</p>;
  const triggerLabel = AUTOMATION_TRIGGER_LABELS[summary.trigger];
  if (summary.result === 'held') return <p>상태 자동화 · {triggerLabel} · {summary.reason}</p>;

  const { candidateTickets, heldEvent, occurredAt, outcomes } = summary;
  const outcomesWithLabels = [
    { count: outcomes.changed, label: '상태 변경' },
    { count: outcomes.no_op, label: '이미 목표 상태' },
    { count: outcomes.blocked, label: '전환 차단' },
    { count: outcomes.ignored, label: '적용 보류' },
    { count: candidateTickets - delivery.automationRuns, label: '활성 규칙 범위 없음' },
  ];
  const outcomesText = outcomesWithLabels.filter(({ count }) => count > 0).map(({ count, label }) => `${label} ${count}건`).join(' · ');
  return <div>
    <p><strong>상태 자동화 · {triggerLabel}</strong></p>
    <p>대상 티켓 {candidateTickets}건 · {candidateTickets ? outcomesText : '확인된 자동화 대상 티켓이 없습니다.'}</p>
    {heldEvent && <p>{heldEvent.reason}</p>}
    {occurredAt ? <p>발생 시각 <time dateTime={occurredAt}>{new Date(occurredAt).toLocaleString('ko-KR')}</time></p>
      : <p>이벤트 발생 시각 확인 불가</p>}
  </div>;
}

export function GitlabWebhookStatusPanel({ settings }: { settings: GitlabSettings }) {
  const { version, projectIds, webhookSecretConfigured, signingTokenConfigured } = settings;
  const hasRepositories = projectIds.length > 0;
  const authenticationConfigured = webhookSecretConfigured || signingTokenConfigured;
  const [state, setState] = useState<ReceiptState>({ kind: 'loading' });
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  const request = useRef<AbortController | null>(null);

  const readStatus = useCallback(() => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    void api<GitlabWebhookStatus>('/integrations/gitlab/webhook-status', { signal: controller.signal, cache: 'no-store' }).then(status => {
      if (request.current !== controller) return;
      if (status.settingsVersion !== version) {
        setState({ kind: 'error', message: '연결 설정이 변경되었습니다. 최신 설정을 불러온 뒤 다시 확인하세요.' });
        return;
      }
      setState({ kind: 'ready', status });
    }).catch(() => {
      if (request.current === controller) setState({ kind: 'error', message: '웹훅 수신 상태를 불러오지 못했습니다.' });
    }).finally(() => {
      if (request.current === controller) request.current = null;
    });
  }, [version]);

  useEffect(() => {
    if (hasRepositories) readStatus();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [hasRepositories, readStatus]);

  const deliveries = state.kind === 'ready'
    ? new Map(state.status.repositories.map(repository => [repository.repositoryId, repository]))
    : null;

  return <section className={cn(cardSurface, cardPadding, 'col-span-full text-base text-fg-secondary [overflow-wrap:anywhere] [&_p]:my-1.5')} aria-labelledby="gitlab-webhook-status-title">
    <div className={cn(cardHeading, 'mb-2')}>
      <h2 id="gitlab-webhook-status-title" className={cardTitle}>GitLab 웹훅 수신 확인</h2>
      <Button variant="outline" type="button" disabled={!hasRepositories || state.kind === 'loading'} onClick={() => {
        setState({ kind: 'loading' });
        readStatus();
      }}><RefreshCw size={14} aria-hidden="true" />수신 상태 새로고침</Button>
    </div>
    {hasRepositories ? <>
      <p>저장소별 최근 수신과 이벤트별 반영 결과를 확인합니다. 업무 연결 0건도 인증 수신에 포함됩니다.</p>
      {state.kind === 'loading' && <p role="status">웹훅 수신 상태를 확인하는 중입니다.</p>}
      {state.kind === 'error' && <p className={errorText} role="alert">{state.message}</p>}
      {deliveries && <ul className="m-0 mt-3 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] items-start gap-2 p-0" aria-label="저장소별 웹훅 수신 상태">
        {projectIds.map(repositoryId => {
          const repository = deliveries.get(repositoryId);
          const delivery = repository?.lastDelivery;
          const events = GITLAB_WEBHOOK_TRACKED_EVENTS.map(event => ({
            event,
            receipt: repository?.lastAcceptedByEvent?.[event] ??
              (delivery?.event === event && !delivery.duplicate ? delivery : undefined),
          }));
          const observed = events.filter(({ receipt }) => receipt).length;
          return <li key={repositoryId}><section aria-label={`저장소 ${repositoryId}`} className="h-full rounded-md border border-border-default bg-layer-1 px-3 py-2.5">
            <h3 className="m-0 flex flex-wrap items-center gap-2 text-md font-semibold text-fg-primary">저장소 {repositoryId} {delivery ? <span className={cn(pill, pillTone.ok)}>인증 수신 확인</span>
              : <span className={cn(pill, pillTone.neutral)}>{authenticationConfigured ? '인증 수신 대기' : '웹훅 인증 미설정'}</span>}</h3>
            {delivery && <>
              <p>{gitlabWebhookEventLabels[delivery.event]} · {gitlabWebhookAuthenticationLabels[delivery.authentication]}</p>
              <p><time dateTime={delivery.receivedAt}>{new Date(delivery.receivedAt).toLocaleString('ko-KR')}</time></p>
              <p>{deliveryResult(delivery)}</p>
              <GitlabWebhookAutomationResult delivery={delivery} />
            </>}
            <details className="mt-2 border-t border-border-subtle" open={expanded.has(repositoryId)} onToggle={event => {
              const open = event.currentTarget.open;
              setExpanded(previous => {
                if (previous.has(repositoryId) === open) return previous;
                const next = new Set(previous);
                if (open) next.add(repositoryId);
                else next.delete(repositoryId);
                return next;
              });
            }}>
              <summary className="min-h-9 cursor-pointer py-1.5 font-semibold text-fg-primary">이벤트별 수신 {observed}/{events.length}</summary>
              <ul className="m-0 list-none p-0" aria-label="이벤트별 인증 수신" role="list">
                {events.map(({ event, receipt }) => <li key={event} className="grid grid-cols-[minmax(5.7rem,.7fr)_minmax(0,1fr)] gap-x-2.5 gap-y-1 border-t border-border-subtle py-1.5">
                  <strong>{gitlabWebhookEventLabels[event]}</strong>
                  {receipt ? <div>
                    <p><time dateTime={receipt.receivedAt}>{new Date(receipt.receivedAt).toLocaleString('ko-KR')}</time> · {gitlabWebhookAuthenticationLabels[receipt.authentication]}</p>
                    <p>{deliveryResult(receipt)}</p>
                    <GitlabWebhookAutomationResult delivery={receipt} />
                  </div> : <span className="text-fg-secondary">{authenticationConfigured ? '수신 대기' : '인증 미설정'}</span>}
                </li>)}
              </ul>
            </details>
          </section></li>;
        })}
      </ul>}
    </> : <p>GitLab 프로젝트 ID를 입력하고 연결 설정을 저장해 주세요.</p>}
  </section>;
}
