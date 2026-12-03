'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Check, Tag, X } from 'lucide-react';
import { PRIORITY, type Issue, type Priority, type SavedViewState } from '../../shared/types';
import {
  ISSUE_VIEW_LABEL_FILTER_LIMIT, ISSUE_VIEW_LABEL_MAX_LENGTH, issuePriorityLabelFilterLabels, issueViewLabelName,
  parseIssueViewLabelFilter, parseIssueViewPriorities,
} from '../../shared/issue-view';
import { afterAcceptedNavigation } from '../lib/navigation';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { NativeSelect } from '@/src/components/ui/native-select';

const chipList = 'm-0 flex max-w-full min-w-0 list-none flex-wrap items-center gap-1.5 p-0';

type Filters = Pick<SavedViewState['filters'], 'priorities' | 'labels'>;
type Draft = {
  priorities: Priority[];
  include: string[];
  exclude: string[];
  match: 'any' | 'all';
  presence: '' | 'set' | 'empty';
};

const priorities = Object.keys(PRIORITY) as Priority[];

function fromFilter(value: Filters): Draft {
  return {
    priorities: value.priorities ?? [],
    include: value.labels?.include ?? [],
    exclude: value.labels?.exclude ?? [],
    match: value.labels?.match ?? 'any',
    presence: value.labels?.presence ?? '',
  };
}

function toFilter(draft: Draft): Filters {
  return {
    priorities: parseIssueViewPriorities(draft.priorities),
    labels: parseIssueViewLabelFilter({
      include: draft.include, exclude: draft.exclude, match: draft.match,
      ...(draft.presence ? { presence: draft.presence } : {}),
    }),
  };
}

function LabelChoices({ title, available, selected, onChange }: {
  title: string;
  available: ReadonlySet<string>;
  selected: string[];
  onChange: (labels: string[]) => void;
}) {
  const [candidate, setCandidate] = useState('');
  const input = useRef<HTMLSelectElement>(null);
  const inputId = useId();
  const options = [...available].filter(label => !selected.includes(label));
  if (candidate && !options.includes(candidate)) options.unshift(candidate);
  const limitReached = selected.length >= ISSUE_VIEW_LABEL_FILTER_LIMIT;

  function addLabel() {
    if (!candidate || limitReached || selected.includes(candidate)) return;
    setCandidate('');
    onChange([...selected, candidate]);
    input.current?.focus();
  }

  return <div className="min-w-0">
    <label htmlFor={inputId}>{title}</label>
    <div className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-1.5">
      <NativeSelect ref={input} id={inputId} wrapperClassName="w-full" value={candidate}
        disabled={limitReached} onChange={event => setCandidate(event.target.value)}>
        <option value="">{limitReached ? `최대 ${ISSUE_VIEW_LABEL_FILTER_LIMIT}개 선택됨` : '라벨 선택'}</option>
        {options.map(label => <option key={label} value={label}>{issueViewLabelName(label)}</option>)}
      </NativeSelect>
      <Button variant="outline" type="button" aria-label={`${title} 추가`} disabled={!candidate || limitReached}
        onClick={addLabel}>추가</Button>
    </div>
    {selected.length > 0 && <ul className={`${chipList} mt-1`} aria-label={`선택한 ${title}`}>
      {selected.map(label => <li key={label} className="max-w-full">
        <Button type="button" variant="outline" size="sm" className="h-auto min-h-7 py-0.5 text-left text-sm whitespace-normal"
          aria-label={`${title} 제거: ${issueViewLabelName(label)}`}
          onClick={() => {
            onChange(selected.filter(value => value !== label));
            requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
          }}>
          <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{issueViewLabelName(label)}{available.has(label) ? '' : ' (현재 사용 안 함)'}</span>
          <X aria-hidden="true" />
        </Button>
      </li>)}
    </ul>}
  </div>;
}

export function IssuePriorityLabelFilters({ issues, value, onApply }: {
  issues: readonly Issue[];
  value: Filters;
  onApply: (filters: Filters) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => fromFilter(value));
  const [error, setError] = useState('');
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const dirty = useRef(false);
  const summary = issuePriorityLabelFilterLabels(value);
  const available = useMemo(() => new Set(issues.flatMap(issue => issue.labels)
    .filter(label => label.length > 0 && label.length <= ISSUE_VIEW_LABEL_MAX_LENGTH).sort()), [issues]);

  const discard = useCallback(() => {
    dirty.current = false;
    setError('');
    setOpen(false);
  }, []);

  useEffect(() => {
    function guard(event: Event) {
      if (event.defaultPrevented || !dirty.current) return;
      if (!window.confirm('적용하지 않은 우선순위·라벨 조건을 버리고 이동할까요?')) event.preventDefault();
      else afterAcceptedNavigation(event, discard);
    }
    function unload(event: BeforeUnloadEvent) {
      if (!dirty.current) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('donefac:navigate', guard);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('donefac:navigate', guard);
      window.removeEventListener('beforeunload', unload);
    };
  }, [discard]);

  function update(change: Partial<Draft>) {
    const next = { ...draft, ...change };
    dirty.current = JSON.stringify(toFilter(next)) !== JSON.stringify(value);
    setDraft(next);
    setError('');
  }

  function close() {
    discard();
    toggle.current?.focus({ preventScroll: true });
  }

  function cancel() {
    if (!dirty.current || window.confirm('적용하지 않은 우선순위·라벨 조건을 버리고 닫을까요?')) close();
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      onApply(toFilter(draft));
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '우선순위·라벨 조건을 확인하세요.');
    }
  }

  return <div className="my-2 min-w-0">
    <div className="flex flex-wrap items-center gap-1.5">
      <Button ref={toggle} variant={summary.length ? 'secondary' : 'ghost'} type="button"
        aria-expanded={open} aria-controls={panelId} onClick={() => {
          if (open) cancel();
          else { setDraft(fromFilter(value)); setOpen(true); }
        }}><Tag aria-hidden="true" />우선순위·라벨 필터</Button>
      {summary.length > 0 && <ul className={chipList} aria-label="적용된 우선순위·라벨 조건">
        {summary.map(label => <li key={label} className="max-w-full rounded-sm border border-border-subtle bg-layer-1 px-1.5 py-0.5 text-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-fg-secondary">{label}</li>)}
      </ul>}
    </div>
    <section id={panelId} className="mt-1 w-[min(660px,100%)] rounded-lg border border-border-default bg-surface-1 p-3.5 text-sm text-fg-primary" aria-label="우선순위·라벨 필터" hidden={!open}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}>
      {open && <form onSubmit={apply}>
        <fieldset className="m-0 mb-3 flex min-w-0 flex-wrap gap-x-3.5 gap-y-1.5 border-0 p-0">
          <legend className="mb-1 p-0">우선순위</legend>
          {priorities.map(priority => <label key={priority} className="inline-flex min-h-8 items-center gap-1.5">
            <Checkbox checked={draft.priorities.includes(priority)} onCheckedChange={checked => update({
              priorities: checked === true
                ? [...draft.priorities, priority]
                : draft.priorities.filter(value => value !== priority),
            })} />{PRIORITY[priority]}
          </label>)}
        </fieldset>
        <div className="grid grid-cols-2 gap-3 max-[520px]:grid-cols-1 max-[520px]:gap-2.5">
          <LabelChoices title="포함 라벨" available={available} selected={draft.include}
            onChange={include => update({ include, ...(include.length ? {} : { match: 'any' }) })} />
          <LabelChoices title="제외 라벨" available={available} selected={draft.exclude}
            onChange={exclude => update({ exclude })} />
          <label className="grid min-w-0 gap-1">포함 조건
            <NativeSelect wrapperClassName="w-full" value={draft.match} disabled={draft.include.length === 0}
              onChange={event => update({ match: event.target.value as Draft['match'] })}>
              <option value="any">하나 이상</option>
              <option value="all">모두</option>
            </NativeSelect>
          </label>
          <label className="grid min-w-0 gap-1">라벨 유무
            <NativeSelect wrapperClassName="w-full" value={draft.presence}
              onChange={event => update({ presence: event.target.value as Draft['presence'] })}>
              <option value="">전체</option>
              <option value="set">라벨 있음</option>
              <option value="empty">라벨 없음</option>
            </NativeSelect>
          </label>
        </div>
        {error && <p className="mt-2 mb-0 text-sm text-danger-fg" role="alert">{error}</p>}
        <footer className="mt-3.5 flex flex-wrap justify-end gap-1.5">
          <Button variant="ghost" type="button" onClick={cancel}>편집 취소</Button>
          <Button variant="ghost" type="button"
            onClick={() => { onApply({ priorities: undefined, labels: undefined }); close(); }}>우선순위·라벨 초기화</Button>
          <Button type="submit"><Check aria-hidden="true" />적용</Button>
        </footer>
      </form>}
    </section>
  </div>;
}
