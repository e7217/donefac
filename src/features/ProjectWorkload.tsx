'use client';

import { useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, BarChart3, CalendarClock, SlidersHorizontal, X } from 'lucide-react';
import type { FeatureProps, Issue, ProjectWorkloadCapacity, ProjectWorkloadResult, SchedulePreview, ScheduleUndoScope, User, WorkloadIncompleteReason } from '../../shared/types';
import { calendarDate, calendarDay, defaultWorkCalendar, isCalendarDate } from '../../shared/calendar';
import { calculateProjectWorkload, defaultWorkloadCapacity } from '../../shared/project-workload';
import { projectWorkflow } from '../../shared/workflow-helpers';
import { formatWorklogMinutes } from '../lib/worklogs';
import { errorMessage } from './schedule-utils';
import { WorkloadCapacityEditor } from './WorkloadCapacityEditor';
import type { ScheduleApplyResult } from './AutomaticScheduleDialog';
import { WorkloadLevelDialog } from './WorkloadLevelDialog';
import { WorkloadOverloadList } from './WorkloadOverloadList';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { Toggle } from '@/src/components/ui/toggle';
import { cn } from '@/src/lib/utils';
import { detailBox, workloadStyles } from './workload-styles';
/* Only the frozen `.workload-choices .gantt-checkbox-label` rule is left there until the cleanup step. */
import './project-workload.css';

const ws = workloadStyles;

const PAGE_DAYS = 14;
const INPUT_PAGE = 12;
export const WORKLOAD_INCOMPLETE_REASONS: Record<WorkloadIncompleteReason, string> = {
  unassigned: '담당자 미지정',
  'missing-dates': '일정 미정',
  'missing-effort': '계획 작업 시간 미정',
  'no-working-days': '기간에 근무일 없음',
};

type WorkloadRange = { startDate: string; endDate: string };
type LevelSelection = WorkloadRange & { initialUserId?: string };
type TrackDraft = (id: string, dirty: boolean, pending?: boolean) => void;
export type WorkloadSelection = { userId: string; date: string };
type WorkloadProps = FeatureProps & WorkloadRange & {
  undoScope: ScheduleUndoScope;
  onDraftChange?: TrackDraft;
  onBeforeLevel?: () => boolean;
  scheduleBusy?: boolean;
  onScheduleApplied?: (result: ScheduleApplyResult) => Promise<void> | void;
  levelIssueIds?: string[];
};
type SummaryProps = Pick<FeatureProps, 'data' | 'projectId'> & WorkloadRange & { preview: SchedulePreview };

function useWorkloadInput(data: FeatureProps['data'], projectId: string, startDate: string, endDate: string) {
  return useMemo(() => {
    const project = data.projects.find(value => value.id === projectId);
    const calendar = data.calendars?.find(value => value.projectId === projectId) ?? defaultWorkCalendar(projectId, project?.createdAt);
    const capacity = data.workloadCapacities?.find(value => value.projectId === projectId) ?? defaultWorkloadCapacity(projectId, project?.createdAt);
    const issues = data.issues.filter(issue => issue.projectId === projectId);
    const terminalStatusIds = projectWorkflow(data, projectId).statuses.filter(value => value.category === 'done' || value.category === 'cancelled').map(value => value.id);
    return { startDate, endDate, calendar, capacity, issues, userIds: data.users.map(user => user.id), terminalStatusIds };
  }, [data, projectId, startDate, endDate]);
}

const shortDate = (value: string) => `${Number(value.slice(5, 7))}.${Number(value.slice(8))}`;
const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
const weekday = (value: string) => weekdays[new Date(`${value}T00:00:00Z`).getUTCDay()];
const displayMinutes = formatWorklogMinutes;

export function focusWorkloadButton(...buttons: (HTMLButtonElement | null)[]) {
  buttons.find(button => button?.isConnected && !button.disabled)?.focus();
}

export function ProjectWorkload(props: WorkloadProps) {
  return <WorkloadPanel key={`${props.projectId}:${props.actorId}`} {...props} />;
}

function WorkloadPanel({ data, projectId, actorId, startDate, endDate, refresh, notify, openIssue,
  undoScope, onDraftChange, onBeforeLevel, scheduleBusy, onScheduleApplied, levelIssueIds }: WorkloadProps) {
  const input = useWorkloadInput(data, projectId, startDate, endDate);
  const [localCapacity, setLocalCapacity] = useState<ProjectWorkloadCapacity | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [levelSelection, setLevelSelection] = useState<LevelSelection | null>(null);
  const [pageStart, setPageStart] = useState<string | null>(null);
  const [selected, setSelected] = useState<WorkloadSelection | null>(null);
  const [missingPage, setMissingPage] = useState(0);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const levelButton = useRef<HTMLButtonElement>(null);
  const levelOpener = useRef<HTMLButtonElement>(null);
  const detailSection = useRef<HTMLElement>(null);
  const detailCloseButton = useRef<HTMLButtonElement>(null);
  const detailOpener = useRef<HTMLButtonElement>(null);
  const capacity = localCapacity && localCapacity.version > input.capacity.version ? localCapacity : input.capacity;
  const result = useMemo(() => {
    try { return { workload: calculateProjectWorkload({ ...input, capacity }), error: '' }; }
    catch (cause) { return { workload: null, error: errorMessage(cause) }; }
  }, [input, capacity]);
  const workload = result.workload;
  const usersById = useMemo(() => new Map(data.users.map(user => [user.id, user])), [data.users]);
  const issuesById = useMemo(() => new Map(input.issues.map(issue => [issue.id, issue])), [input.issues]);
  const first = pageStart && pageStart >= startDate && pageStart <= endDate ? calendarDay(pageStart) - calendarDay(startDate) : 0;
  const days = workload?.days.slice(first, first + PAGE_DAYS) ?? [];
  const focusedRow = selected && workload?.rows.find(row => row.userId === selected.userId);
  const focusedDay = selected && days.some(day => day.date === selected.date) && focusedRow?.days.find(day => day.date === selected.date);
  const incomplete = workload?.incomplete ?? [];
  const missingOffset = Math.min(missingPage, Math.max(0, Math.ceil(incomplete.length / INPUT_PAGE) - 1)) * INPUT_PAGE;
  const levelDisabled = !actorId || editorOpen || scheduleBusy || Boolean(levelSelection);

  function movePage(amount: number) {
    const start = Math.min(calendarDay(endDate), Math.max(calendarDay(startDate), calendarDay(startDate) + first + amount));
    setPageStart(calendarDate(start));
    setSelected(null);
    detailOpener.current = null;
  }
  function selectDay(selection: WorkloadSelection | null, opener: HTMLButtonElement) {
    detailOpener.current = selection ? opener : null;
    setSelected(selection);
  }
  function selectOverload(selection: WorkloadSelection, opener: HTMLButtonElement) {
    if (!days.some(day => day.date === selection.date)) {
      const startDay = calendarDay(startDate);
      const page = Math.floor((calendarDay(selection.date) - startDay) / PAGE_DAYS);
      setPageStart(calendarDate(startDay + page * PAGE_DAYS));
    }
    selectDay(selection, opener);
    requestAnimationFrame(() => {
      detailSection.current?.focus({ preventScroll: true });
      detailSection.current?.scrollIntoView({ block: 'nearest' });
    });
  }
  function closeDetails() {
    const opener = detailOpener.current;
    detailOpener.current = null;
    setSelected(null);
    requestAnimationFrame(() => focusWorkloadButton(opener, levelButton.current, settingsButton.current));
  }
  function closeEditor() {
    setEditorOpen(false);
    requestAnimationFrame(() => settingsButton.current?.focus());
  }
  function openLevel(opener: HTMLButtonElement, initialUserId?: string) {
    if (onBeforeLevel && !onBeforeLevel()) return;
    levelOpener.current = opener;
    setLevelSelection({ initialUserId, startDate, endDate });
  }
  function closeLevel() {
    const opener = levelOpener.current;
    levelOpener.current = null;
    setLevelSelection(null);
    requestAnimationFrame(() => focusWorkloadButton(opener, detailCloseButton.current, levelButton.current, settingsButton.current));
  }

  return <Card role="region" className={ws.panel} aria-label="담당자별 업무량">
    <header className={ws.heading}>
      <div><h2 className={ws.title}><BarChart3 size={17} />담당자별 업무량</h2><p className={ws.lead}>프로젝트의 완료·취소 전 업무에 입력한 계획 시간을 근무일에 나누어 표시합니다.</p></div>
      <div className={ws.actions}>
        {Boolean(workload?.overloadedCells) && onScheduleApplied && <Button ref={levelButton} variant="outline" type="button"
          aria-haspopup="dialog" disabled={levelDisabled} onClick={event => openLevel(event.currentTarget)}>
          <CalendarClock size={15} aria-hidden="true" />과부하 일정 조정
        </Button>}
        <Button ref={settingsButton} variant="outline" type="button" onClick={() => setEditorOpen(true)} disabled={editorOpen} aria-expanded={editorOpen}>
          <SlidersHorizontal size={15} aria-hidden="true" />가용 시간 설정
        </Button>
      </div>
    </header>
    {levelSelection && onScheduleApplied && <WorkloadLevelDialog projectId={projectId} actorId={actorId} undoScope={undoScope}
      startDate={levelSelection.startDate} endDate={levelSelection.endDate} initialUserId={levelSelection.initialUserId}
      projectName={data.projects.find(project => project.id === projectId)?.name ?? projectId}
      availableUserIds={workload?.rows.filter(row => row.overloadedDays > 0).map(row => row.userId) ?? []}
      selectedIssueIds={levelIssueIds} users={usersById} issues={issuesById}
      onDraftChange={onDraftChange} onClose={closeLevel} onApplied={onScheduleApplied} />}
    {editorOpen && <WorkloadCapacityEditor route={`/projects/${encodeURIComponent(projectId)}/workload-capacity`} users={data.users} current={capacity} defaultDate={days[0]?.date ?? startDate}
      onSnapshot={setLocalCapacity} onClose={closeEditor} onDraftChange={onDraftChange} refresh={refresh} notify={notify} />}
    {result.error && <p className={ws.error} role="alert">{result.error}</p>}
    {workload && <>
      <div className={ws.summary} aria-label="간트 표시 기간 업무량 요약">
        <div><small>계획 작업 시간</small><strong>{displayMinutes(workload.totalScheduledMinutes)}</strong></div>
        <div><small>가용 시간</small><strong>{displayMinutes(workload.totalAvailableMinutes)}</strong></div>
        <div className={workload.overloadedCells ? ws.summaryAlert : undefined}><small>초과한 담당자·일</small><strong>{workload.overloadedCells.toLocaleString('ko-KR')}</strong></div>
        <div><small>입력 확인</small><strong>{incomplete.length.toLocaleString('ko-KR')}개</strong></div>
      </div>
      <WorkloadOverloadList rows={workload.rows} users={usersById} selected={selected} onSelect={selectOverload} />
      {days.length > 0 && <>
        <div className={ws.period}>
          <small>{startDate} ~ {endDate} · 하루 기본 {displayMinutes(capacity.defaultDailyMinutes)}</small>
          <div className={ws.periodControls}>
            <Button variant="ghost" size="icon" aria-label="이전 업무량 기간" disabled={first === 0} type="button" onClick={() => movePage(-PAGE_DAYS)}><ArrowLeft size={15} /></Button>
            <Input className={ws.periodDate} type="date" aria-label="업무량 시작일" min={startDate} max={endDate} value={days[0].date} onChange={event => {
              const date = event.target.value;
              if (isCalendarDate(date) && date >= startDate && date <= endDate) {
                setPageStart(date);
                setSelected(null);
                detailOpener.current = null;
              }
            }} />
            <Button variant="ghost" size="icon" aria-label="다음 업무량 기간" disabled={first + PAGE_DAYS >= workload.days.length} type="button" onClick={() => movePage(PAGE_DAYS)}><ArrowRight size={15} /></Button>
          </div>
        </div>
        <WorkloadTable days={days} rows={workload.rows} first={first} users={usersById} selected={selected} onSelect={selectDay} />
      </>}
      {selected && focusedDay && <section ref={detailSection} tabIndex={-1} className={detailBox} aria-label="날짜별 업무 배분">
        <div className={ws.sectionHeading}>
          <div><h3>{usersById.get(selected.userId)?.name} · {selected.date}</h3><p className={ws.lead}>계획 {displayMinutes(focusedDay.scheduledMinutes)} · 가용 {displayMinutes(focusedDay.availableMinutes)}</p></div>
          <div className={ws.actions}>
            {focusedDay.scheduledMinutes > focusedDay.availableMinutes && onScheduleApplied &&
              <Button variant="outline" type="button" aria-haspopup="dialog" disabled={levelDisabled}
                onClick={event => openLevel(event.currentTarget, selected.userId)}>
                <CalendarClock size={15} aria-hidden="true" />이 담당자 일정 조정
              </Button>}
            <Button ref={detailCloseButton} variant="ghost" size="icon" type="button" aria-label="업무 배분 닫기" onClick={closeDetails}><X size={16} /></Button>
          </div>
        </div>
        {focusedDay.allocations.length === 0 && <p className={ws.empty}>배분된 작업 시간이 없습니다.</p>}
        <ul className={ws.items}>
          {focusedDay.allocations.map(allocation => {
            const issue = issuesById.get(allocation.issueId);
            return issue && <li key={issue.id}><WorkloadIssueLink issue={issue} openIssue={openIssue} /><span>{displayMinutes(allocation.minutes)}</span></li>;
          })}
        </ul>
      </section>}
      {incomplete.length > 0 && <section className={ws.box} aria-label="업무량 입력 확인">
        <div className={ws.sectionHeading}><div><h3>입력 확인</h3><p className={ws.lead}>일정이나 계획 작업 시간을 확인할 업무 {incomplete.length.toLocaleString('ko-KR')}개</p></div></div>
        <ul className={ws.items}>
          {incomplete.slice(missingOffset, missingOffset + INPUT_PAGE).map(value => {
            const issue = issuesById.get(value.issueId);
            return issue && <li key={issue.id}><WorkloadIssueLink issue={issue} openIssue={openIssue} /><span>{value.reasons.map(reason => WORKLOAD_INCOMPLETE_REASONS[reason]).join(' · ')}</span></li>;
          })}
        </ul>
        {incomplete.length > INPUT_PAGE && <div className={ws.pageActions}>
          <span>{missingOffset + 1}~{Math.min(missingOffset + INPUT_PAGE, incomplete.length)} / {incomplete.length.toLocaleString('ko-KR')}</span>
          <Button variant="ghost" type="button" disabled={missingOffset === 0} onClick={() => setMissingPage(missingOffset / INPUT_PAGE - 1)}>이전 업무</Button>
          <Button variant="ghost" type="button" disabled={missingOffset + INPUT_PAGE >= incomplete.length} onClick={() => setMissingPage(missingOffset / INPUT_PAGE + 1)}>다음 업무</Button>
        </div>}
      </section>}
    </>}
  </Card>;
}


export function WorkloadTable({ days, rows, first = 0, users, selected, onSelect, stickyHeader = false }: {
  days: ProjectWorkloadResult['days'];
  rows: ProjectWorkloadResult['rows'];
  first?: number;
  users: ReadonlyMap<string, User>;
  selected: WorkloadSelection | null;
  onSelect: (selection: WorkloadSelection | null, opener: HTMLButtonElement) => void;
  stickyHeader?: boolean;
}) {
  const cellDescription = useId();
  /* Separate borders keep the sticky first column and header outlined while the grid scrolls. */
  const border = 'border-r border-b border-border-subtle last:border-r-0';
  const firstColumn = 'sticky left-0 z-1 h-auto min-w-24 max-w-[145px] bg-layer-1 px-2.5 py-1.5 max-[600px]:min-w-[75px] max-[600px]:max-w-[108px]';
  const head = cn(border, 'h-auto min-w-[91px] bg-layer-1 px-2 py-1.5 text-sm font-semibold text-fg-tertiary', stickyHeader && 'sticky top-0 z-2');
  return <div className={cn('min-w-0 max-w-full overflow-auto rounded-md border border-border-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand',
    stickyHeader && 'max-h-[min(48vh,420px)]')} role="region" aria-label="업무량 표 가로 스크롤" tabIndex={0}>
    <Table className="border-separate border-spacing-0 text-left text-sm" containerClassName="overflow-visible" aria-label="일별 계획 작업 시간과 가용 시간">
      <TableHeader className="[&_tr]:border-0"><TableRow className="hover:bg-transparent"><TableHead scope="col" className={cn(head, firstColumn, stickyHeader && 'z-3')}>담당자</TableHead>
        {days.map(day => <TableHead scope="col" key={day.date} className={head}>
          <time dateTime={day.date} title={day.date}>{shortDate(day.date)} <span className="ml-0.5 text-2xs font-normal">{weekday(day.date)}</span></time>
        </TableHead>)}</TableRow></TableHeader>
      <TableBody className="[&>tr:last-child>*]:border-b-0">{rows.map((row, rowIndex) => {
        const user = users.get(row.userId);
        if (!user) return null;
        return <TableRow key={row.userId} className="border-0 hover:bg-transparent"><TableHead scope="row" className={cn(border, firstColumn, 'font-normal text-fg-primary [&>*]:block [&>*]:truncate')}>
          <strong title={user.name} className="font-semibold">{user.name}</strong><small className="text-2xs text-fg-tertiary">{row.overloadedDays > 0 ? `초과 ${row.overloadedDays}일` : '초과 없음'}</small></TableHead>
          {row.days.slice(first, first + days.length).map((day, index) => {
            const overload = day.scheduledMinutes > day.availableMinutes;
            const isSelected = selected?.userId === row.userId && selected?.date === day.date;
            const label = `${day.date} ${user.name} 업무량`;
            const descriptionId = `${cellDescription}-${rowIndex}-${index}`;
            return <TableCell key={day.date} className={cn(border, 'p-0', !days[index].working && 'bg-layer-1')}>
              {/* `is-overloaded` is a marker the workload specs read. */}
              <Toggle pressed={isSelected} aria-label={label} className={cn(workloadCell, overload && cn('is-overloaded', overloadedCell))}
                aria-describedby={`${descriptionId}-planned ${descriptionId}-available`}
                data-scheduled-minutes={day.scheduledMinutes} data-available-minutes={day.availableMinutes}
                onClick={event => onSelect(isSelected ? null : { userId: row.userId, date: day.date }, event.currentTarget)}>
                <strong id={`${descriptionId}-planned`} className="block font-semibold">{displayMinutes(day.scheduledMinutes)}</strong>
                <small id={`${descriptionId}-available`} className={cn('mt-0.5 block text-2xs', overload ? 'text-danger-fg' : 'text-fg-tertiary')}>{overload ? '초과 · ' : ''}가용 {displayMinutes(day.availableMinutes)}</small>
              </Toggle>
            </TableCell>;
          })}</TableRow>;
      })}</TableBody>
    </Table>
    {rows.length === 0 && <p className={cn(ws.empty, 'px-2.5 pt-2 pb-3')}>등록된 팀원이 없습니다.</p>}
  </div>;
}

/* Heat-map cells: a pressed cell gets an inset brand ring instead of the Toggle's selected fill, so the overload tint stays readable. */
const workloadCell = 'block h-auto min-h-[45px] w-full min-w-[91px] whitespace-nowrap rounded-none px-2 py-1.5 text-left text-sm font-normal text-fg-primary hover:bg-transparent hover:text-fg-primary hover:shadow-[inset_0_0_0_1px_var(--brand)] focus-visible:ring-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand data-[state=on]:bg-transparent data-[state=on]:text-fg-primary data-[state=on]:shadow-[inset_0_0_0_2px_var(--brand)]';
const overloadedCell = 'bg-danger-subtle text-danger-fg hover:bg-danger-subtle hover:text-danger-fg data-[state=on]:bg-danger-subtle data-[state=on]:text-danger-fg';

export function WorkloadIssueLink({ issue, openIssue }: { issue: Pick<Issue, 'id' | 'key' | 'title'>; openIssue: FeatureProps['openIssue'] }) {
  return <Button variant="link" className={issueLinkButton} type="button" onClick={() => openIssue(issue.id)}><span>{issue.key}</span><strong className="font-semibold text-fg-primary">{issue.title}</strong></Button>;
}

/* An issue key and title that opens the issue; it wraps instead of truncating. */
export const issueLinkButton = 'h-auto min-w-0 flex-wrap items-baseline justify-start gap-x-1.5 gap-y-0.5 whitespace-normal px-0 py-0.5 text-left text-sm font-normal [overflow-wrap:anywhere] hover:no-underline hover:[&>strong]:underline';

type Day = ProjectWorkloadResult['rows'][number]['days'][number];

function compareDays(before: ProjectWorkloadResult, after: ProjectWorkloadResult) {
  return after.rows.flatMap((row, rowIndex) => row.days.flatMap((day, dayIndex) => {
    const previous = before.rows[rowIndex].days[dayIndex];
    if (previous.scheduledMinutes === day.scheduledMinutes) return [];
    return [{ userId: row.userId, previous, day }];
  }));
}

function projection(input: ReturnType<typeof useWorkloadInput>, preview: SchedulePreview) {
  const changes = new Map(preview.changes.map(change => [change.id, change]));
  const issues = input.issues.filter(issue => changes.has(issue.id));
  const calendarVersion = preview.calendarVersions?.[input.calendar.projectId];
  if (issues.length !== changes.size || (calendarVersion !== undefined && calendarVersion !== input.calendar.version) || issues.some(issue => {
    const change = changes.get(issue.id)!;
    return change.version !== issue.version || change.fromStart !== issue.startDate || change.fromEnd !== issue.endDate;
  })) return { stale: true } as const;
  const current = calculateProjectWorkload(input);
  const projected = calculateProjectWorkload({ ...input, issues: input.issues.map(issue => {
    const change = changes.get(issue.id);
    return change ? { ...issue, startDate: change.toStart, endDate: change.toEnd } : issue;
  }) });
  return { stale: false, current, projected, days: compareDays(current, projected) } as const;
}

const showDay = (day: Day) => `${displayMinutes(day.scheduledMinutes)} / ${displayMinutes(day.availableMinutes)}`;

export function WorkloadPreviewSummary({ data, projectId, startDate, endDate, preview }: SummaryProps) {
  const input = useWorkloadInput(data, projectId, startDate, endDate);
  const estimate = useMemo(() => {
    try { return projection(input, preview); }
    catch (cause) { return { error: errorMessage(cause) } as const; }
  }, [input, preview]);
  return <section className={previewBox} aria-label="일정 미리보기 업무량 비교">
    {'error' in estimate ? <p>업무량 미리보기를 표시할 수 없습니다. {estimate.error}</p> : estimate.stale ? <p>업무나 달력이 변경되었습니다. 일정을 다시 미리 보면 업무량을 비교할 수 있습니다.</p> : <>
      <strong>일정 미리보기 · 초과 {estimate.current.overloadedCells} → {estimate.projected.overloadedCells} 담당자·일</strong>
      <p>{startDate} ~ {endDate} · 계획 / 가용 시간</p>
      {estimate.days.length === 0 && <p>표시 기간에 담당자별 계획 시간 변경이 없습니다.</p>}
      {estimate.days.length > 0 && <ul className="my-1 list-none p-0 [&>li]:flex [&>li]:flex-wrap [&>li]:justify-between [&>li]:gap-x-2 [&>li]:gap-y-0.5 [&>li]:border-t [&>li]:border-border-subtle [&>li]:py-1 [&_strong]:font-semibold">{estimate.days.slice(0, 6).map(({ userId, previous, day }) => <li key={`${userId}:${day.date}`}>
        <span>{data.users.find(user => user.id === userId)?.name ?? userId} · {day.date}</span><strong>{showDay(previous)} → {showDay(day)}</strong>
      </li>)}</ul>}
      {estimate.days.length > 6 && <small>변경된 담당자·일 {estimate.days.length}개 중 6개 표시</small>}
    </>}
  </section>;
}

export function GanttWorkloadPreviewSummary({ allProjects = false, projectId, ...props }: SummaryProps & { allProjects?: boolean }) {
  if (!allProjects) return <WorkloadPreviewSummary {...props} projectId={projectId} />;
  return <TeamGanttWorkloadPreview {...props} />;
}

const previewBox = 'my-2 rounded-md border border-border-subtle bg-layer-1 px-3 py-2 text-sm text-fg-primary [&_p]:my-1';

function TeamGanttWorkloadPreview({ data, startDate, endDate, preview }: Omit<SummaryProps, 'projectId'>) {
  const [projectId, setProjectId] = useState('');
  const projects = useMemo(() => {
    const issueProjects = new Map(data.issues.map(issue => [issue.id, issue.projectId]));
    const changesByProject = new Map<string, SchedulePreview['changes']>();
    for (const change of preview.changes) {
      const id = issueProjects.get(change.id);
      if (!id) return null;
      const changes = changesByProject.get(id);
      if (changes) changes.push(change);
      else changesByProject.set(id, [change]);
    }
    const affected = data.projects.flatMap(project => {
      const changes = changesByProject.get(project.id);
      return changes ? [{ project, changes }] : [];
    });
    return affected.length === changesByProject.size ? affected : null;
  }, [data.issues, data.projects, preview.changes]);
  const selected = projects?.find(({ project }) => project.id === projectId) ?? projects?.[0];
  const scoped = useMemo(() => selected ? { ...preview, changes: selected.changes } : null, [preview, selected]);

  if (!projects) return <section className={previewBox} aria-label="일정 미리보기 업무량 비교">
    <p>업무나 프로젝트가 변경되었습니다. 일정을 다시 미리 보면 업무량을 비교할 수 있습니다.</p>
  </section>;
  if (!selected || !scoped) return null;
  const { project } = selected;
  return <div className="my-2 text-sm">
    {projects.length > 1 ? <label className="flex flex-wrap items-center gap-x-2 gap-y-1">업무량 비교 프로젝트
      <NativeSelect wrapperClassName="max-w-full" className="truncate" value={project.id} onChange={event => setProjectId(event.currentTarget.value)}>
        {projects.map(({ project }) => <option value={project.id} key={project.id}>{project.key} · {project.name}</option>)}
      </NativeSelect>
    </label> : <strong className="[overflow-wrap:anywhere]">업무량 비교 · {project.key} · {project.name}</strong>}
    <WorkloadPreviewSummary data={data} projectId={project.id} startDate={startDate} endDate={endDate} preview={scoped} />
  </div>;
}
