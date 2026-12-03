'use client';

import { useEffect, useId, useMemo, useRef, useState, type ComponentProps, type FormEvent, type ReactNode, type Ref } from 'react';
import { Check, ChevronDown, ChevronUp, Clock3, Loader2, RotateCcw, Undo2 } from 'lucide-react';
import { PRIORITY, type CustomFieldDefinition, type CustomFieldValue, type Issue, type IssueRequiredField, type PlanningKind, type WorkspaceSnapshot } from '../../shared/types';
import { allowedNextStatuses, requiredFieldsFor, statusMeta } from '../../shared/workflow-helpers';
import { fieldApplies, fieldValueLabel, hasCustomValue, issueTypeMeta, projectIssueSchema, requiredFieldLabels, visibleIssueFieldIds } from '../../shared/issue-schema';
import { MAX_PLANNED_EFFORT_MINUTES } from '../../shared/project-workload';
import { Popover, PopoverContent, PopoverTrigger } from '@/src/components/ui/popover';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';
import { cn } from '@/src/lib/utils';
import { CustomFieldInput, IssueTypeSelect } from './CustomFields';
import { IssueReporterSelect } from './IssueReporterSelect';
import { PLAN_ID_FIELDS, PlanningSelect } from './PlanningSelectors';
import type { IssueFieldChange, IssueFieldGroup } from './issue-autosave';

/**
 * A status change requested from outside the picker (GitLab suggestion, automation run) that needs required fields.
 * `carried` holds the required-field values of an earlier step for the same status that the server turned down.
 */
export interface IssueStatusRequest { id: number; status: string; patch?: Record<string, unknown>; carried?: Record<string, unknown> }

export interface IssuePropertiesPanelProps {
  issue: Issue;
  data: WorkspaceSnapshot;
  collapsed: boolean;
  compact: boolean;
  save(change: IssueFieldChange): Promise<void>;
  savingGroups: ReadonlySet<IssueFieldGroup>;
  /** Changes held behind an earlier save whose result is not confirmed yet. */
  waitingGroups?: ReadonlySet<IssueFieldGroup>;
  failedGroups: ReadonlyMap<IssueFieldGroup, string>;
  onRetry(group: IssueFieldGroup): void;
  scheduleActions: ReactNode;
  /** Drops a failed change and shows the saved value again. */
  onDiscard?(group: IssueFieldGroup): void;
  /** Extra control shown with a status failure, such as the open blocker link. */
  statusFailureAction?: ReactNode;
  statusRequest?: IssueStatusRequest | null;
  onStatusRequestHandled?(): void;
  disabled?: boolean;
}

type SummaryChipsProps = Pick<IssuePropertiesPanelProps, 'issue' | 'data' | 'save'> &
  Partial<Pick<IssuePropertiesPanelProps, 'statusRequest' | 'onStatusRequestHandled' | 'disabled'>>;

const POPOVER_LAYER = 'z-[400]';
const EMPTY = '미지정';

function userName(data: WorkspaceSnapshot, id: string | null | undefined, empty = EMPTY) {
  if (!id) return empty;
  return data.users.find(user => user.id === id)?.name ?? '현재 팀원 없음';
}

function planningName(data: WorkspaceSnapshot, issue: Issue, kind: PlanningKind) {
  const id = issue[PLAN_ID_FIELDS[kind]];
  if (id) return data.planningItems?.find(item => item.id === id)?.name ?? issue[kind] ?? id;
  return issue[kind] || EMPTY;
}

function periodLabel(issue: Pick<Issue, 'startDate' | 'endDate'>) {
  if (!issue.startDate && !issue.endDate) return '미정';
  return `${issue.startDate || '미정'} – ${issue.endDate || '미정'}`;
}

function emptyBaseValue(value: unknown) {
  return value === null || value === undefined || (typeof value === 'string' && !value.trim()) ||
    (Array.isArray(value) && !value.some(item => typeof item === 'string' && item.trim()));
}

function baseRequiredValue(issue: Issue, field: IssueRequiredField): unknown {
  if (field === 'cycle' || field === 'module' || field === 'release') return issue[PLAN_ID_FIELDS[field]] ?? issue[field];
  return issue[field as keyof Issue];
}

/**
 * Fields to ask for before a status change: required fields of the new status that are empty or
 * hidden now (the server rejects hidden fields unless the transition requires them), and
 * required custom fields that only become visible in the new status.
 */
export function statusChangeRequirements(data: WorkspaceSnapshot, issue: Issue, toStatus: string): IssueRequiredField[] {
  const required = requiredFieldsFor(data, issue.projectId, issue.type, toStatus, issue.status);
  const schema = projectIssueSchema(data, issue.projectId);
  const values = issue.customFields ?? {};
  const visibleNow = visibleIssueFieldIds(schema, issue);
  const visibleNext = visibleIssueFieldIds(schema, { ...issue, status: toStatus });
  const result = new Set<IssueRequiredField>();
  for (const field of required) {
    if (field.startsWith('custom:')) {
      const id = field.slice('custom:'.length);
      if (!hasCustomValue(values[id]) || !visibleNow.has(id)) result.add(field);
    } else if (emptyBaseValue(baseRequiredValue(issue, field))) result.add(field);
  }
  for (const field of schema.fields) {
    if (field.required && !field.archived && fieldApplies(field, issue.type) && visibleNext.has(field.id) &&
        !visibleNow.has(field.id) && !hasCustomValue(values[field.id])) result.add(`custom:${field.id}`);
  }
  return [...result];
}

function PickerButton({ label, display, variant, className, ...props }: ComponentProps<'button'> & { label: string; display: ReactNode; variant: 'row' | 'chip' }) {
  return <button type="button"
    className={cn(variant === 'row'
      ? 'flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-left text-sm text-fg-primary hover:bg-layer-1-hover focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-55'
      : 'inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-border-subtle bg-surface-1 px-2.5 text-sm text-fg-secondary hover:bg-layer-1-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-55',
    className)} {...props}>
    {variant === 'chip' && <span className="text-fg-tertiary">{label}</span>}
    <span className="min-w-0 truncate">{display}</span>
  </button>;
}

/** A labelled value that opens an in-place picker. `display` must be the plain-text value for the accessible name. */
function Picker({ label, display, variant, disabled, children, open: controlledOpen, onOpenChange, dot, triggerRef }: {
  label: string; display: string; variant: 'row' | 'chip'; disabled?: boolean; dot?: string;
  children: (close: () => void) => ReactNode;
  open?: boolean; onOpenChange?: (open: boolean) => void; triggerRef?: Ref<HTMLButtonElement>;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <PickerButton ref={triggerRef} label={label} variant={variant} disabled={disabled} display={dot
        ? <span className="inline-flex min-w-0 items-center gap-1.5"><span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ background: dot }} /><span className="truncate">{display}</span></span>
        : display} aria-label={`${label}: ${display}`} />
    </PopoverTrigger>
    <PopoverContent aria-label={`${label} 선택`} className={cn(POPOVER_LAYER, 'w-64')}>
      {children(() => setOpen(false))}
    </PopoverContent>
  </Popover>;
}

type Option = { value: string; label: string; color?: string; disabled?: boolean };

function OptionList({ options, selected, onSelect }: { options: Option[]; selected: string; onSelect: (value: string) => void }) {
  return <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
    {options.map(option => <button key={option.value} type="button" aria-pressed={option.value === selected} disabled={option.disabled}
      className="flex min-h-8 items-center gap-2 rounded-md px-2 text-left text-sm text-fg-primary hover:bg-layer-1-hover focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-55 aria-pressed:bg-selected"
      onClick={() => onSelect(option.value)}>
      {option.color && <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ background: option.color }} />}
      <span className="min-w-0 flex-1 truncate">{option.label}</span>
      {option.value === selected && <Check className="size-4 text-brand-fg" aria-hidden="true" />}
    </button>)}
  </div>;
}

function ApplyForm({ children, onApply, onClear, applyDisabled }: { children: ReactNode; onApply: () => void; onClear?: () => void; applyDisabled?: boolean }) {
  return <form className="flex flex-col gap-2" onSubmit={(event: FormEvent) => { event.preventDefault(); if (!applyDisabled) onApply(); }}>
    {children}
    <div className="flex justify-end gap-1.5">
      {onClear && <Button type="button" variant="ghost" size="sm" onClick={onClear}>지우기</Button>}
      <Button type="submit" size="sm" disabled={applyDisabled}>적용</Button>
    </div>
  </form>;
}

function DateEditor({ label, value, onSave }: { label: string; value: string | null | undefined; onSave: (value: string | null) => void }) {
  const [draft, setDraft] = useState(value ?? '');
  return <ApplyForm onApply={() => onSave(draft || null)} onClear={value ? () => onSave(null) : undefined} applyDisabled={(draft || null) === (value ?? null)}>
    <Input type="date" aria-label={label} value={draft} onChange={event => setDraft(event.target.value)} />
  </ApplyForm>;
}

function NumberEditor({ label, value, max, step, onSave }: { label: string; value: number | null | undefined; max?: number; step: number; onSave: (value: number | null) => void }) {
  const [draft, setDraft] = useState(value == null ? '' : String(value));
  const parsed = draft === '' ? null : Number(draft);
  const invalid = parsed !== null && (!Number.isFinite(parsed) || parsed < 0 || (max !== undefined && parsed > max) || (step === 1 && !Number.isInteger(parsed)));
  return <ApplyForm onApply={() => onSave(parsed)} onClear={value != null ? () => onSave(null) : undefined} applyDisabled={invalid || parsed === (value ?? null)}>
    <Input type="number" aria-label={label} min={0} max={max} step={step} placeholder="미정" value={draft} aria-invalid={invalid || undefined}
      onChange={event => setDraft(event.target.value)} />
  </ApplyForm>;
}

function parseLabels(value: string) { return [...new Set(value.split(',').map(label => label.trim()).filter(Boolean))]; }

function LabelsEditor({ value, onSave }: { value: string[]; onSave: (labels: string[]) => void }) {
  const [draft, setDraft] = useState(value.join(', '));
  const next = parseLabels(draft);
  return <ApplyForm onApply={() => onSave(next)} applyDisabled={JSON.stringify(next) === JSON.stringify(value)}>
    <Input aria-label="라벨" placeholder="쉼표로 구분" value={draft} onChange={event => setDraft(event.target.value)} />
  </ApplyForm>;
}

function PeopleEditor({ data, selected, onChange }: { data: WorkspaceSnapshot; selected: string[]; onChange: (ids: string[]) => void }) {
  return <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto" role="group" aria-label="참여자 목록">
    {data.users.map(user => {
      const checked = selected.includes(user.id);
      return <label key={user.id} className="flex min-h-8 items-center gap-2 rounded-md px-2 text-sm text-fg-primary hover:bg-layer-1-hover">
        <input type="checkbox" checked={checked} onChange={() => onChange(checked ? selected.filter(id => id !== user.id) : [...selected, user.id])} />
        <span className="truncate">{user.name}</span>
      </label>;
    })}
  </div>;
}

function ParentEditor({ data, issue, onSave }: { data: WorkspaceSnapshot; issue: Issue; onSave: (id: string | null) => void }) {
  const [query, setQuery] = useState('');
  const candidates = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return data.issues.filter(value => value.projectId === issue.projectId && value.id !== issue.id &&
      (!needle || `${value.key} ${value.title}`.toLowerCase().includes(needle))).slice(0, 50);
  }, [data.issues, issue.id, issue.projectId, query]);
  return <div className="flex flex-col gap-2">
    <Input aria-label="상위 업무 검색" placeholder="키 또는 제목" value={query} onChange={event => setQuery(event.target.value)} />
    <OptionList selected={issue.parentId ?? ''} onSelect={value => onSave(value || null)}
      options={[{ value: '', label: '없음' }, ...candidates.map(value => ({ value: value.id, label: `${value.key} · ${value.title}` }))]} />
  </div>;
}

function CustomFieldEditor({ field, value, data, onSave }: { field: CustomFieldDefinition; value: CustomFieldValue; data: WorkspaceSnapshot; onSave: (value: CustomFieldValue) => void }) {
  const [draft, setDraft] = useState<CustomFieldValue>(value);
  return <ApplyForm onApply={() => onSave(draft)} onClear={hasCustomValue(value) ? () => onSave(null) : undefined}
    applyDisabled={JSON.stringify(draft ?? null) === JSON.stringify(value ?? null)}>
    <CustomFieldInput field={field} value={draft} label={field.name} users={data.users} onChange={setDraft} multipleControl="checkboxes" />
  </ApplyForm>;
}

type StepValues = Record<string, unknown>;

function RequiredStepInput({ field, data, issue, value, onChange }: { field: IssueRequiredField; data: WorkspaceSnapshot; issue: Issue; value: unknown; onChange: (value: unknown) => void }) {
  const label = requiredFieldLabels(data, issue.projectId, [field])[0];
  if (field.startsWith('custom:')) {
    const definition = projectIssueSchema(data, issue.projectId).fields.find(candidate => candidate.id === field.slice('custom:'.length));
    if (!definition) return null;
    return <div className="flex flex-col gap-1"><span className="text-sm text-fg-secondary">{label}</span>
      <CustomFieldInput field={definition} value={(value ?? null) as CustomFieldValue} label={label} users={data.users} required
        onChange={onChange} multipleControl="checkboxes" /></div>;
  }
  const control = (() => {
    switch (field) {
      case 'assigneeId':
        return <select className="field" aria-label={label} value={(value as string | null) ?? ''} onChange={event => onChange(event.target.value || null)}>
          <option value="">{EMPTY}</option>{data.users.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
        </select>;
      case 'collaboratorIds':
        return <PeopleEditor data={data} selected={(value as string[] | undefined) ?? []} onChange={onChange} />;
      case 'startDate': case 'endDate': case 'dueDate':
        return <Input type="date" aria-label={label} value={(value as string | null) ?? ''} onChange={event => onChange(event.target.value || null)} />;
      case 'estimate':
        return <Input type="number" min={0} step={0.5} aria-label={label} value={value == null ? '' : String(value)}
          onChange={event => onChange(event.target.value === '' ? null : Number(event.target.value))} />;
      case 'labels':
        return <Input aria-label={label} placeholder="쉼표로 구분" value={Array.isArray(value) ? value.join(', ') : String(value ?? '')}
          onChange={event => onChange(event.target.value)} />;
      case 'parentId':
        return <select className="field" aria-label={label} value={(value as string | null) ?? ''} onChange={event => onChange(event.target.value || null)}>
          <option value="">없음</option>
          {data.issues.filter(candidate => candidate.projectId === issue.projectId && candidate.id !== issue.id)
            .map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.key} · {candidate.title}</option>)}
        </select>;
      case 'cycle': case 'module': case 'release':
        return <PlanningSelect data={data} projectId={issue.projectId} kind={field} value={(value as string | null) ?? null}
          existingId={issue[PLAN_ID_FIELDS[field]]} ariaLabel={label} onChange={onChange} />;
      case 'description':
        return <textarea className="field" aria-label={label} rows={3} value={String(value ?? '')} onChange={event => onChange(event.target.value)} />;
      default:
        return <Input aria-label={label} value={String(value ?? '')} onChange={event => onChange(event.target.value)} />;
    }
  })();
  return <div className="flex flex-col gap-1"><span className="text-sm text-fg-secondary">{label}</span>{control}</div>;
}

function stepInitialValue(issue: Issue, field: IssueRequiredField): unknown {
  if (field.startsWith('custom:')) return issue.customFields?.[field.slice('custom:'.length)] ?? null;
  return baseRequiredValue(issue, field) ?? null;
}

/** The value a step patch holds for `field`, or undefined when it holds none. */
function stepValueFromPatch(field: IssueRequiredField, patch: Record<string, unknown>): unknown {
  if (field.startsWith('custom:')) return (patch.customFields as Record<string, unknown> | undefined)?.[field.slice('custom:'.length)];
  if (field === 'cycle' || field === 'module' || field === 'release') return patch[PLAN_ID_FIELDS[field]];
  return patch[field];
}

function stepPatch(issue: Issue, status: string, fields: IssueRequiredField[], values: StepValues) {
  const patch: Record<string, unknown> = { status };
  const custom: Record<string, CustomFieldValue> = {};
  for (const field of fields) {
    const value = values[field];
    if (field.startsWith('custom:')) custom[field.slice('custom:'.length)] = (value ?? null) as CustomFieldValue;
    else if (field === 'cycle' || field === 'module' || field === 'release') patch[PLAN_ID_FIELDS[field]] = value ?? null;
    else if (field === 'labels') patch.labels = Array.isArray(value) ? value : parseLabels(String(value ?? ''));
    else patch[field] = value ?? null;
  }
  if (Object.keys(custom).length) patch.customFields = { ...(issue.customFields ?? {}), ...custom };
  return patch;
}

function stepValueMissing(field: IssueRequiredField, value: unknown) {
  if (field.startsWith('custom:')) return !hasCustomValue(value as CustomFieldValue);
  if (field === 'labels') return !(Array.isArray(value) ? value : parseLabels(String(value ?? ''))).length;
  return emptyBaseValue(value);
}

function StatusPicker({ issue, data, save, variant, disabled, request, onRequestHandled }: {
  issue: Issue; data: WorkspaceSnapshot; save: IssuePropertiesPanelProps['save']; variant: 'row' | 'chip'; disabled?: boolean;
  request?: IssueStatusRequest | null; onRequestHandled?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<{ status: string; fields: IssueRequiredField[]; values: StepValues; patch?: Record<string, unknown>; missing?: boolean } | null>(null);
  const headingId = useId();
  const meta = statusMeta(data, issue.projectId, issue.status);
  const statuses = allowedNextStatuses(data, issue);

  function choose(status: string, extra?: Record<string, unknown>) {
    if (status === issue.status) { setOpen(false); return; }
    const fields = statusChangeRequirements(data, issue, status);
    if (fields.length) {
      setStep({ status, fields, patch: extra, values: Object.fromEntries(fields.map(field => [field, stepInitialValue(issue, field)])) });
      setOpen(true);
      return;
    }
    setOpen(false);
    void save({ group: 'typeStatus', patch: { status, ...extra } });
  }

  // An outside request (GitLab suggestion, automation run) only reaches the picker when it needs the required-field step.
  const [seenRequest, setSeenRequest] = useState<number>();
  if (request && request.id !== seenRequest) {
    setSeenRequest(request.id);
    const fields = statusChangeRequirements(data, issue, request.status);
    const carried = request.carried;
    setStep({ status: request.status, fields, patch: request.patch, values: Object.fromEntries(fields.map(field => {
      const kept = carried ? stepValueFromPatch(field, carried) : undefined;
      return [field, kept === undefined ? stepInitialValue(issue, field) : kept];
    })) });
    setOpen(true);
  }
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!request || request.id !== seenRequest) return;
    // The request comes from further down the panel; bring the picker's anchor into view so its step is on screen.
    trigger.current?.scrollIntoView({ block: 'nearest' });
    onRequestHandled?.();
  }, [request, seenRequest, onRequestHandled]);

  function confirm() {
    if (!step) return;
    if (step.fields.some(field => stepValueMissing(field, step.values[field]))) { setStep({ ...step, missing: true }); return; }
    const patch = { ...stepPatch(issue, step.status, step.fields, step.values), ...step.patch };
    setStep(null);
    setOpen(false);
    void save({ group: 'typeStatus', patch });
  }

  return <Picker label="상태" display={meta.label} dot={meta.color} variant={variant} disabled={disabled} open={open} triggerRef={trigger}
    onOpenChange={next => { setOpen(next); if (!next) setStep(null); }}>
    {() => step ? <div role="group" aria-labelledby={headingId} className="flex flex-col gap-2.5">
      <div id={headingId} className="text-sm font-semibold text-fg-primary">필수 속성 입력</div>
      <p className="m-0 text-xs text-fg-tertiary">{statusMeta(data, issue.projectId, step.status).label}(으)로 바꾸려면 아래 속성이 필요합니다.</p>
      {step.fields.map(field => <RequiredStepInput key={field} field={field} data={data} issue={issue} value={step.values[field]}
        onChange={value => setStep(current => current && { ...current, missing: false, values: { ...current.values, [field]: value } })} />)}
      {step.missing && <p className="m-0 text-xs text-danger-fg" role="alert">필수 속성을 모두 입력해 주세요.</p>}
      <div className="flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" onClick={() => setStep(null)}>취소</Button>
        <Button type="button" size="sm" onClick={confirm}>확인</Button>
      </div>
    </div> : <OptionList selected={issue.status} onSelect={status => choose(status)}
      options={statuses.map(status => ({ value: status.id, label: status.label, color: status.color }))} />}
  </Picker>;
}

function AssigneePicker({ issue, data, save, variant, disabled }: { issue: Issue; data: WorkspaceSnapshot; save: IssuePropertiesPanelProps['save']; variant: 'row' | 'chip'; disabled?: boolean }) {
  return <Picker label="담당자" display={userName(data, issue.assigneeId)} variant={variant} disabled={disabled}>
    {close => <OptionList selected={issue.assigneeId ?? ''} onSelect={value => { close(); void save({ group: 'assigneeId', patch: { assigneeId: value || null } }); }}
      options={[{ value: '', label: EMPTY }, ...data.users.map(user => ({ value: user.id, label: user.name, color: user.color }))]} />}
  </Picker>;
}

function PriorityPicker({ issue, save, variant, disabled }: { issue: Issue; save: IssuePropertiesPanelProps['save']; variant: 'row' | 'chip'; disabled?: boolean }) {
  return <Picker label="우선순위" display={PRIORITY[issue.priority] ?? issue.priority} variant={variant} disabled={disabled}>
    {close => <OptionList selected={issue.priority} onSelect={value => { close(); void save({ group: 'priority', patch: { priority: value } }); }}
      options={Object.entries(PRIORITY).map(([value, label]) => ({ value, label }))} />}
  </Picker>;
}

function PlanningPicker({ issue, data, save, kind, label, variant, disabled }: { issue: Issue; data: WorkspaceSnapshot; save: IssuePropertiesPanelProps['save']; kind: PlanningKind; label: string; variant: 'row' | 'chip'; disabled?: boolean }) {
  const field = PLAN_ID_FIELDS[kind];
  return <Picker label={label} display={planningName(data, issue, kind)} variant={variant} disabled={disabled}>
    {close => <PlanningSelect data={data} projectId={issue.projectId} kind={kind} value={issue[field] ?? null} existingId={issue[field]}
      legacyLabel={issue[kind]} ariaLabel={label} onChange={id => { close(); void save({ group: field, patch: { [field]: id } }); }} />}
  </Picker>;
}

function PeriodPicker({ issue, save, disabled }: { issue: Issue; save: IssuePropertiesPanelProps['save']; disabled?: boolean }) {
  const [start, setStart] = useState(issue.startDate ?? '');
  const [end, setEnd] = useState(issue.endDate ?? '');
  return <Picker label="기간" display={periodLabel(issue)} variant="chip" disabled={disabled}>
    {close => <ApplyForm applyDisabled={(start || null) === (issue.startDate ?? null) && (end || null) === (issue.endDate ?? null)} onApply={() => {
      close();
      void save({ group: 'dates', patch: { startDate: start || null, endDate: end || null } });
    }}>
      <label className="flex flex-col gap-1 text-sm text-fg-secondary">시작일<Input type="date" aria-label="시작일" value={start} onChange={event => setStart(event.target.value)} /></label>
      <label className="flex flex-col gap-1 text-sm text-fg-secondary">종료일<Input type="date" aria-label="종료일" value={end} onChange={event => setEnd(event.target.value)} /></label>
    </ApplyForm>}
  </Picker>;
}

export function IssueSummaryChips({ issue, data, save, statusRequest, onStatusRequestHandled, disabled }: SummaryChipsProps) {
  return <div role="group" aria-label="속성 요약" className="mt-2 flex flex-wrap gap-1.5">
    <StatusPicker issue={issue} data={data} save={save} variant="chip" disabled={disabled} request={statusRequest} onRequestHandled={onStatusRequestHandled} />
    <AssigneePicker issue={issue} data={data} save={save} variant="chip" disabled={disabled} />
    <PriorityPicker issue={issue} save={save} variant="chip" disabled={disabled} />
    <PeriodPicker key={`${issue.startDate}:${issue.endDate}`} issue={issue} save={save} disabled={disabled} />
    <PlanningPicker issue={issue} data={data} save={save} kind="cycle" label="사이클" variant="chip" disabled={disabled} />
  </div>;
}

function Row({ label, group, props, children, after }: { label: string; group?: IssueFieldGroup; props: IssuePropertiesPanelProps; children: ReactNode; after?: ReactNode }) {
  const failure = group ? props.failedGroups.get(group) : undefined;
  const saving = group ? props.savingGroups.has(group) && !failure : false;
  const waiting = group ? Boolean(props.waitingGroups?.has(group)) && !failure : false;
  return <div className="flex flex-col gap-1">
    <div className="flex min-h-8 items-center gap-2">
      <span className="w-24 shrink-0 truncate text-sm text-fg-tertiary">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
      {saving && <Loader2 className="size-3.5 shrink-0 animate-spin text-fg-tertiary" aria-label={`${label} 저장 중`} />}
      {waiting && <span className="inline-flex shrink-0 text-fg-tertiary" role="img" aria-label={`${label} 저장 대기 중`}
        title="앞선 제목·본문 저장 결과를 확인한 뒤 저장합니다"><Clock3 className="size-3.5" aria-hidden="true" /></span>}
    </div>
    {failure && group && <div className="ml-26 flex flex-col gap-1 rounded-md border border-danger-border bg-danger-subtle px-2 py-1.5">
      <p className="m-0 text-xs text-danger-fg" role="alert">{failure}</p>
      <div className="flex flex-wrap gap-1">
        <Button type="button" size="sm" variant="ghost" onClick={() => props.onRetry(group)}><RotateCcw aria-hidden="true" />다시 시도</Button>
        {props.onDiscard && <Button type="button" size="sm" variant="ghost" onClick={() => props.onDiscard?.(group)}><Undo2 aria-hidden="true" />되돌리기</Button>}
        {group === 'typeStatus' && props.statusFailureAction}
      </div>
    </div>}
    {after}
  </div>;
}

export function IssuePropertiesPanel(props: IssuePropertiesPanelProps) {
  const { issue, data, save, collapsed, compact, scheduleActions, disabled } = props;
  const [more, setMore] = useState(false);
  if (collapsed) return <></>;
  const schema = projectIssueSchema(data, issue.projectId);
  const visible = visibleIssueFieldIds(schema, issue);
  const values = issue.customFields ?? {};
  const customFields = schema.fields.filter(field => (!field.archived && fieldApplies(field, issue.type) && visible.has(field.id)) || hasCustomValue(values[field.id]));
  const parent = data.issues.find(value => value.id === issue.parentId);
  const collaborators = issue.collaboratorIds.map(id => userName(data, id)).join(', ');
  const typeName = issueTypeMeta(data, issue.projectId, issue.type).name;
  const reporter = issue.reporterId === undefined ? '확인되지 않음' : userName(data, issue.reporterId);
  const dateRow = (field: 'startDate' | 'endDate' | 'dueDate', label: string) => <Row label={label} group="dates" props={props}>
    <Picker label={label} display={issue[field] || '미정'} variant="row" disabled={disabled}>
      {close => <DateEditor key={issue[field] ?? ''} label={label} value={issue[field]} onSave={value => { close(); void save({ group: 'dates', patch: { [field]: value } }); }} />}
    </Picker>
  </Row>;
  // The date group failure is shown once, under the last date row.
  const datesProps = { ...props, failedGroups: new Map([...props.failedGroups].filter(([group]) => group !== 'dates')) };
  const dateRowQuiet = (field: 'startDate' | 'endDate', label: string) => <Row label={label} group="dates" props={datesProps}>
    <Picker label={label} display={issue[field] || '미정'} variant="row" disabled={disabled}>
      {close => <DateEditor key={issue[field] ?? ''} label={label} value={issue[field]} onSave={value => { close(); void save({ group: 'dates', patch: { [field]: value } }); }} />}
    </Picker>
  </Row>;

  return <section aria-label="업무 속성" className={cn('flex flex-col gap-0.5', compact ? 'border-b border-border-subtle pb-4' : 'p-4')}>
    <h3 className="m-0 mb-1.5 text-sm font-semibold text-fg-secondary">속성</h3>
    <Row label="상태" group="typeStatus" props={props}>
      <StatusPicker issue={issue} data={data} save={save} variant="row" disabled={disabled} request={props.statusRequest} onRequestHandled={props.onStatusRequestHandled} />
    </Row>
    <Row label="담당자" group="assigneeId" props={props}><AssigneePicker issue={issue} data={data} save={save} variant="row" disabled={disabled} /></Row>
    <Row label="우선순위" group="priority" props={props}><PriorityPicker issue={issue} save={save} variant="row" disabled={disabled} /></Row>
    {dateRowQuiet('startDate', '시작일')}
    {dateRowQuiet('endDate', '종료일')}
    {dateRow('dueDate', '목표 마감일')}
    {scheduleActions && <div className="flex flex-col gap-2 py-1.5">{scheduleActions}</div>}
    <Row label="사이클" group="cycleId" props={props}><PlanningPicker issue={issue} data={data} save={save} kind="cycle" label="사이클" variant="row" disabled={disabled} /></Row>
    <Row label="상위 업무" group="parentId" props={props}>
      <Picker label="상위 업무" display={parent ? `${parent.key} ${parent.title}` : '없음'} variant="row" disabled={disabled}>
        {close => <ParentEditor data={data} issue={issue} onSave={id => { close(); void save({ group: 'parentId', patch: { parentId: id } }); }} />}
      </Picker>
    </Row>
    <Row label="라벨" group="labels" props={props}>
      <Picker label="라벨" display={issue.labels.join(', ') || '없음'} variant="row" disabled={disabled}>
        {close => <LabelsEditor value={issue.labels} onSave={labels => { close(); void save({ group: 'labels', patch: { labels } }); }} />}
      </Picker>
    </Row>
    <Row label="참여자" group="collaboratorIds" props={props}>
      <Picker label="참여자" display={collaborators || '없음'} variant="row" disabled={disabled}>
        {() => <PeopleEditor data={data} selected={issue.collaboratorIds}
          onChange={ids => void save({ group: 'collaboratorIds', patch: { collaboratorIds: ids } })} />}
      </Picker>
    </Row>
    <button type="button" aria-expanded={more} onClick={() => setMore(value => !value)}
      className="mt-1 flex min-h-8 items-center gap-1 self-start rounded-md px-2 text-sm text-fg-secondary hover:bg-layer-1-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-brand">
      {more ? <ChevronUp className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
      {more ? '속성 접어 두기' : '속성 더 보기'}
    </button>
    {more && <>
      <Row label="유형" group="typeStatus" props={{ ...props, failedGroups: new Map() }}>
        <Picker label="유형" display={typeName} variant="row" disabled={disabled}>
          {close => <IssueTypeSelect data={data} projectId={issue.projectId} value={issue.type} existingType={issue.type}
            onChange={type => { close(); void save({ group: 'typeStatus', patch: { type } }); }} />}
        </Picker>
      </Row>
      <Row label="요청자" group="reporterId" props={props}>
        <Picker label="요청자" display={reporter} variant="row" disabled={disabled}>
          {close => <IssueReporterSelect value={issue.reporterId} users={data.users}
            onChange={reporterId => { close(); void save({ group: 'reporterId', patch: { reporterId } }); }} />}
        </Picker>
      </Row>
      <Row label="모듈" group="moduleId" props={props}><PlanningPicker issue={issue} data={data} save={save} kind="module" label="모듈" variant="row" disabled={disabled} /></Row>
      <Row label="릴리스" group="releaseId" props={props}><PlanningPicker issue={issue} data={data} save={save} kind="release" label="릴리스" variant="row" disabled={disabled} /></Row>
      <Row label="예상 소요" group="estimate" props={props}>
        <Picker label="예상 소요" display={issue.estimate == null ? '미정' : `${issue.estimate}포인트`} variant="row" disabled={disabled}>
          {close => <NumberEditor label="예상 소요 (포인트)" value={issue.estimate} step={0.5}
            onSave={estimate => { close(); void save({ group: 'estimate', patch: { estimate } }); }} />}
        </Picker>
      </Row>
      <Row label="계획 작업 시간" group="plannedEffortMinutes" props={props}>
        <Picker label="계획 작업 시간" display={issue.plannedEffortMinutes == null ? '미정' : `${issue.plannedEffortMinutes}분`} variant="row" disabled={disabled}>
          {close => <NumberEditor label="계획 작업 시간 (분)" value={issue.plannedEffortMinutes} step={1} max={MAX_PLANNED_EFFORT_MINUTES}
            onSave={plannedEffortMinutes => { close(); void save({ group: 'plannedEffortMinutes', patch: { plannedEffortMinutes } }); }} />}
        </Picker>
      </Row>
      {customFields.map(field => {
        const editable = !field.archived && fieldApplies(field, issue.type) && visible.has(field.id);
        const display = fieldValueLabel(field, values[field.id], data.users) || EMPTY;
        return <Row key={field.id} label={field.name} group={`custom:${field.id}`} props={props}>
          {editable ? <Picker label={field.name} display={display} variant="row" disabled={disabled}>
            {close => <CustomFieldEditor field={field} value={values[field.id] ?? null} data={data} onSave={value => {
              close();
              void save({ group: `custom:${field.id}`, patch: { customFields: { ...values, [field.id]: value } } });
            }} />}
          </Picker> : <div className="flex min-w-0 items-center gap-1">
            <span className="block min-w-0 flex-1 truncate px-2 text-sm text-fg-tertiary" aria-label={`${field.name}: ${display}`}>{display} · {field.archived ? '보관됨' : '현재 유형에 미적용'}</span>
            {/* A value kept for an archived field or another type can no longer be edited, but it can still be cleared explicitly. */}
            {(field.archived || !fieldApplies(field, issue.type)) && <Button type="button" size="sm" variant="ghost" disabled={disabled} aria-label={`${field.name} 값 지우기`}
              onClick={() => void save({ group: `custom:${field.id}`, patch: { customFields: { ...values, [field.id]: null } } })}>지우기</Button>}
          </div>}
        </Row>;
      })}
    </>}
  </section>;
}
