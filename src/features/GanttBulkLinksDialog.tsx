'use client';

import { useId, useState, type ReactNode, type RefObject } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { DEPENDENCY_LABELS, DEPENDENCY_TYPES, isDependencyType, MAX_DEPENDENCY_LAG_DAYS } from '../../shared/schedule-dependencies';
import type { DependencyType, Issue, ScheduleBulkLinkAction, ScheduleBulkLinkInput, WorkspaceSnapshot } from '../../shared/types';
import { issueSearchAliasLabel, searchIssueCandidates } from '../../shared/workspace-search';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { RadioGroup, RadioGroupItem } from '@/src/components/ui/radio-group';
import { cn } from '@/src/lib/utils';
import { scheduleDialog as sd } from './ScheduleDialog';

type AnchorChoice = Pick<Issue, 'id' | 'key' | 'title'>;
export type BulkLinkOperation = NonNullable<ScheduleBulkLinkAction['operation']>;
export type BulkLinkRule = { type: DependencyType; lagDays: string };
export type BulkLinkRuleChanges = Record<keyof BulkLinkRule, boolean>;
export type BulkLinkDraft = BulkLinkRule & Pick<ScheduleBulkLinkInput, 'direction'> & { choice: AnchorChoice | null };
export const bulkLinkDateFields = ['startDate', 'endDate'] as const;
export type BulkLinkDateField = typeof bulkLinkDateFields[number];
export type BulkLinkDateChoice = 'saved' | 'draft';
export type BulkLinkDateRow = {
  issue: Issue;
  dates: { field: BulkLinkDateField; base: string | null; saved: string | null; draft: string | null; conflict: boolean; choice?: BulkLinkDateChoice }[];
};

type Props = {
  anchors: readonly Issue[];
  anchor?: Issue;
  issueAliases?: WorkspaceSnapshot['issueAliases'];
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  value: BulkLinkDraft;
  onSearch: (query: string) => void;
  onChange: (draft: BulkLinkDraft) => void;
} & RuleOptions;

type RuleOptions = {
  operation: BulkLinkOperation;
  changes: BulkLinkRuleChanges;
  onChanges: (changes: BulkLinkRuleChanges) => void;
};

const PAGE_SIZE = 12;

/* Field layout shared with SchedulePasteDialog: a wrapping row of 9rem+ columns that stack label and value at 440px. */
export const bulkFieldClasses = {
  row: 'flex flex-wrap gap-x-3 gap-y-2.5',
  field: 'min-w-0 flex-[1_1_9rem] max-[440px]:grid max-[440px]:basis-full max-[440px]:grid-cols-2 max-[440px]:items-center max-[440px]:gap-x-2.5 max-[440px]:gap-y-1.5',
  label: cn(sd.label, 'max-[440px]:m-0'),
  control: 'max-[440px]:col-start-2',
} as const;
const bf = bulkFieldClasses;
const choiceLabel = 'my-0.5 flex items-center gap-2 text-sm font-semibold';
/* Candidate rows in issue search results (also used by the row schedule editor). */
export const candidateButton = 'block h-auto min-h-9 w-full whitespace-normal px-2.5 py-1.5 text-left text-sm font-normal [overflow-wrap:anywhere]';
export const candidateAlias = 'block leading-[1.4] text-fg-secondary [overflow-wrap:anywhere]';

export function GanttBulkLinkFields({ anchors, anchor, issueAliases, searchRef, query, value, onSearch, onChange, ...ruleOptions }: Props) {
  const id = useId();
  const [visible, setVisible] = useState(PAGE_SIZE);
  const results = searchIssueCandidates({ issueAliases }, anchors.filter(issue => issue.id !== anchor?.id), query);

  function choose(choice: AnchorChoice | null) {
    onSearch('');
    setVisible(PAGE_SIZE);
    onChange({ ...value, choice });
    searchRef.current?.focus();
  }

  const chosen = anchor ?? value.choice;
  return (
    <>
      <div className="mb-4">
        <label htmlFor={`${id}-search`} className={sd.label}>기준 업무 검색</label>
        <Input ref={searchRef} id={`${id}-search`} value={query} autoComplete="off"
          placeholder="업무 키, 이전 키 또는 제목" onChange={event => {
            setVisible(PAGE_SIZE);
            onSearch(event.currentTarget.value);
          }} />
        {chosen && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-brand-border bg-selected px-3 py-2 text-sm [overflow-wrap:anywhere]">
            <div role="status" className="[&>*]:block"><strong>선택한 기준 업무</strong><span>{chosen.key} {chosen.title}</span></div>
            <Button type="button" variant="ghost" onClick={() => choose(null)}>선택 해제</Button>
          </div>
        )}
        {chosen && !anchor && <p role="alert" className="my-2.5">기준 업무가 삭제되었거나 다른 프로젝트로 이동했습니다. 기준 업무를 다시 선택해 주세요.</p>}
        {(!anchor || query.trim()) && (
          <>
            {results.length ? (
              <ul className="my-2 grid list-none grid-cols-[repeat(auto-fit,minmax(min(15rem,100%),1fr))] gap-1.5 p-0 max-[440px]:max-h-52 max-[440px]:grid-cols-1 max-[440px]:overflow-y-auto"
                aria-label="기준 업무 검색 결과">
                {results.slice(0, visible).map(({ issue, matchedAliases }) => (
                  <li key={issue.id}>
                    <Button type="button" variant="outline" className={candidateButton} onClick={() => choose(issue)}><strong>{issue.key}</strong> {issue.title}
                      {matchedAliases.length > 0 && <small className={candidateAlias}>{matchedAliases.map(issueSearchAliasLabel).join(' · ')}</small>}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : <p role="status" className="my-2.5">선택할 수 있는 기준 업무가 없습니다.</p>}
            {results.length > visible && <Button type="button" variant="outline" onClick={() => setVisible(count => count + PAGE_SIZE)}>기준 업무 더 보기</Button>}
          </>
        )}
      </div>
      <BulkLinkRuleFields value={value} onChange={rule => onChange({ ...value, ...rule })} {...ruleOptions}>
        <div className={bf.field}>
          <label htmlFor={`${id}-direction`} className={bf.label}>기준 업무 방향</label>
          <NativeSelect id={`${id}-direction`} value={value.direction} wrapperClassName={cn('w-full', bf.control)} onChange={event => {
            const direction = event.currentTarget.value;
            if (direction === 'predecessor' || direction === 'successor') onChange({ ...value, direction });
          }}>
            <option value="predecessor">기준 업무가 선행</option>
            <option value="successor">기준 업무가 후행</option>
          </NativeSelect>
        </div>
      </BulkLinkRuleFields>
    </>
  );
}

export function GanttBulkChainFields({ issues, value, onChange, onMove, ...ruleOptions }: {
  issues: readonly AnchorChoice[];
  value: BulkLinkRule;
  onChange: (rule: BulkLinkRule) => void;
  onMove: (from: number, to: number) => void;
} & RuleOptions) {
  const [announcement, setAnnouncement] = useState('');

  function move(from: number, to: number, button: HTMLButtonElement) {
    const row = button.closest('li');
    onMove(from, to);
    setAnnouncement(`${issues[from].key} 업무를 ${to + 1}번째로 이동했습니다.`);
    requestAnimationFrame(() => {
      if (!row?.isConnected) return;
      const active = document.activeElement;
      if (active !== document.body && !row.contains(active)) return;
      (button.disabled ? row.querySelector<HTMLButtonElement>('button:not(:disabled)') : button)?.focus({ preventScroll: true });
    });
  }

  return <>
    <ol className="mb-4 max-h-[min(18rem,35vh)] list-decimal overflow-y-auto py-1 pr-1 pl-8 marker:font-semibold marker:text-fg-secondary [&>li+li]:mt-1"
      aria-label="선후행 연결 순서">
      {issues.map((issue, index) => <li key={issue.id}>
        <div className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border-default bg-surface-1 px-2 py-1 [overflow-wrap:anywhere]">
          <span><strong>{issue.key}</strong> {issue.title}</span>
          <div className="flex flex-none gap-1">
            {/* 44px targets: the order is edited by touch on narrow screens. */}
            <Button type="button" variant="outline" size="icon" className="size-11" aria-label={`${issue.key} 위로 이동`} title="위로 이동" disabled={index === 0}
              onClick={event => move(index, index - 1, event.currentTarget)}><ArrowUp size={16} aria-hidden="true" /></Button>
            <Button type="button" variant="outline" size="icon" className="size-11" aria-label={`${issue.key} 아래로 이동`} title="아래로 이동" disabled={index === issues.length - 1}
              onClick={event => move(index, index + 1, event.currentTarget)}><ArrowDown size={16} aria-hidden="true" /></Button>
          </div>
        </div>
      </li>)}
    </ol>
    <p className="sr-only" role="status">{announcement}</p>
    <BulkLinkRuleFields value={value} onChange={onChange} {...ruleOptions} />
  </>;
}

export function GanttBulkLinkDateFields({ rows, excluded, onInclude, onChoose, projectNames, pasted = false,
  description = '함께 저장할 날짜를 선택하세요. 제외한 초안은 간트에 남습니다.' }: {
  rows: readonly BulkLinkDateRow[];
  excluded: ReadonlySet<string>;
  onInclude: (id: string, include: boolean) => void;
  onChoose: (id: string, field: BulkLinkDateField, saved: string | null, choice: BulkLinkDateChoice) => void;
  projectNames?: ReadonlyMap<string, string>;
  pasted?: boolean;
  description?: string;
}) {
  const title = useId();
  const input = pasted ? '붙여넣은 값' : '간트 입력';
  return <section className="mt-4" aria-labelledby={title}>
    <h3 id={title} className={sd.sectionTitle}>{pasted ? '붙여넣은 날짜' : '간트 날짜 초안'}</h3>
    <p className="my-2.5">{description}</p>
    <ul className="m-0 max-h-[min(18rem,42vh)] list-none overflow-y-auto rounded-lg border border-border-default p-0 [&>li]:px-3 [&>li]:py-2.5 [&>li]:[overflow-wrap:anywhere] [&>li+li]:border-t [&>li+li]:border-border-subtle">
      {rows.map(({ issue, dates }) => {
        const included = !excluded.has(issue.id);
        const projectName = projectNames?.get(issue.projectId);
        return <li key={issue.id}>
          <label className={cn(choiceLabel, 'items-start')}>
            <Checkbox className="mt-0.5" checked={included} aria-label={`${issue.key} ${pasted ? '붙여넣은 날짜' : '날짜 초안'} 포함`}
              onCheckedChange={checked => onInclude(issue.id, checked === true)} />
            <span><strong>{issue.key}</strong> {issue.title}
              {projectName && <small className="mt-0.5 mb-1 block text-sm font-normal text-fg-secondary [overflow-wrap:anywhere]" data-schedule-project={issue.projectId}>{projectName}</small>}
            </span>
          </label>
          <ul className="my-1 list-none ps-[1.35rem] text-sm">
            {dates.map(({ field, base, saved, draft, conflict, choice }) => {
              const label = field === 'startDate' ? '시작일' : '종료일';
              const group = `${title}-${issue.id}-${field}`;
              return <li key={field}>
                <strong>{label}</strong>{' '}
                {saved === draft ? `${saved ?? '미정'} · 저장됨` : `저장된 값 ${saved ?? '미정'} → ${pasted ? input : '초안'} ${draft ?? '미정'}`}
                {conflict && <span className="block text-fg-secondary">{pasted ? '붙여넣기 전' : '초안 작성 전'} {base ?? '미정'}</span>}
                {conflict && included && <fieldset className="m-0 min-w-0 border-0 p-0" aria-describedby={`${group}-help`}>
                  <legend className="sr-only">{issue.key} {label} 선택</legend>
                  <span id={`${group}-help`} className="sr-only">저장된 값 {saved ?? '미정'}, {input} {draft ?? '미정'}</span>
                  <RadioGroup name={group} className="flex flex-wrap gap-x-4 gap-y-0" value={choice ?? ''}
                    onValueChange={next => onChoose(issue.id, field, saved, next === 'saved' ? 'saved' : 'draft')}>
                    <label className={choiceLabel}><RadioGroupItem value="saved" aria-label={`${issue.key} ${label} 저장값 사용`} />저장값 사용</label>
                    <label className={choiceLabel}><RadioGroupItem value="draft" aria-label={`${issue.key} ${label} ${input} 사용`} />{input} 사용</label>
                  </RadioGroup>
                </fieldset>}
              </li>;
            })}
          </ul>
          {included && dates.some(date => date.conflict && !date.choice) &&
            <p className={cn(sd.error, 'mt-2 mb-0')}>작성 중에 저장된 날짜가 바뀌었습니다. 반영할 값을 고르세요.</p>}
        </li>;
      })}
    </ul>
  </section>;
}

function BulkLinkRuleFields({ value, onChange, children, operation, changes, onChanges }: {
  value: BulkLinkRule;
  onChange: (rule: BulkLinkRule) => void;
  children?: ReactNode;
} & RuleOptions) {
  const id = useId();
  if (operation === 'remove') return children ? <div className={bf.row}>{children}</div> : null;
  const updating = operation === 'update';
  return <div className={bf.row}>
    {children}
    <div className={bf.field}>
      {updating && <label className={cn(choiceLabel, 'mb-1.5 max-[440px]:col-span-2')}>
        <Checkbox checked={changes.type} onCheckedChange={checked => onChanges({ ...changes, type: checked === true })} />
        연결 유형 변경
      </label>}
      <label htmlFor={`${id}-type`} className={bf.label}>연결 유형</label>
      <NativeSelect id={`${id}-type`} value={value.type} wrapperClassName={cn('w-full', bf.control)} disabled={updating && !changes.type} onChange={event => {
        const type = event.currentTarget.value;
        if (isDependencyType(type)) onChange({ ...value, type });
      }}>
        {DEPENDENCY_TYPES.map(type => <option value={type} key={type}>{type} · {DEPENDENCY_LABELS[type]}</option>)}
      </NativeSelect>
    </div>
    <div className={bf.field}>
      {updating && <label className={cn(choiceLabel, 'mb-1.5 max-[440px]:col-span-2')}>
        <Checkbox checked={changes.lagDays} onCheckedChange={checked => onChanges({ ...changes, lagDays: checked === true })} />
        근무일 간격 변경
      </label>}
      <label htmlFor={`${id}-lag`} className={bf.label}>근무일 간격</label>
      <Input id={`${id}-lag`} className={bf.control} type="number" step={1} min={-MAX_DEPENDENCY_LAG_DAYS}
        max={MAX_DEPENDENCY_LAG_DAYS} value={value.lagDays} disabled={updating && !changes.lagDays} required
        onChange={event => onChange({ ...value, lagDays: event.currentTarget.value })} />
    </div>
  </div>;
}
