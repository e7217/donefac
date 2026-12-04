import { calendarDay, isCalendarDate } from './calendar.js';
import { issueDeadline } from './my-work.js';
import type { Issue, WorkspaceSnapshot } from './types.js';
import { statusMeta } from './workflow-helpers.js';

type OverviewData = Pick<WorkspaceSnapshot, 'issues' | 'workflows' | 'issueSchemas'>;

export interface ProjectScheduleItem {
  issue: Issue;
  startDate: string | null;
  endDate: string | null;
  /** Due date, or the end date when no due date is set — the same deadline the team overview queues use. */
  deadline: string | null;
  /** Calendar days from today to the deadline; negative when it has passed. */
  daysLeft: number | null;
}

export interface ProjectOverviewSummary {
  total: number;
  completed: number;
  /** Not done and not cancelled — the team overview "열린 업무" queue. */
  open: number;
  /** Open issues whose deadline is before today — the team overview "마감 초과" queue. */
  overdue: number;
  /** Open issues without a start or end date — the team overview "일정 미정" queue. */
  unscheduled: number;
  /** Any issue in the project, closed or not, carries a date. */
  hasDates: boolean;
  /** Open issues with a date, nearest deadline first. */
  schedule: ProjectScheduleItem[];
}

const date = (value: unknown) => isCalendarDate(value) ? value : null;

/** Counts and schedule preview for the project overview, matching the team overview's issue queue rules. */
export function summarizeProjectOverview(data: OverviewData, projectId: string, today: string): ProjectOverviewSummary {
  const reference = calendarDay(today);
  const summary: ProjectOverviewSummary = { total: 0, completed: 0, open: 0, overdue: 0, unscheduled: 0, hasDates: false, schedule: [] };
  for (const issue of data.issues) {
    if (issue.projectId !== projectId) continue;
    summary.total++;
    const startDate = date(issue.startDate), endDate = date(issue.endDate);
    const deadline = issueDeadline(issue)?.value ?? null;
    if (startDate || endDate || deadline) summary.hasDates = true;
    const category = statusMeta(data, issue.projectId, issue.status).category;
    if (category === 'done') summary.completed++;
    if (category === 'done' || category === 'cancelled') continue;
    summary.open++;
    if (!startDate || !endDate) summary.unscheduled++;
    const daysLeft = deadline ? calendarDay(deadline) - reference : null;
    if (daysLeft !== null && daysLeft < 0) summary.overdue++;
    if (startDate || endDate || deadline) summary.schedule.push({ issue, startDate, endDate, deadline, daysLeft });
  }
  summary.schedule.sort((a, b) => {
    const left = a.deadline ?? a.startDate ?? a.endDate ?? '', right = b.deadline ?? b.startDate ?? b.endDate ?? '';
    return Number(!a.deadline) - Number(!b.deadline) || left.localeCompare(right) ||
      a.issue.key.localeCompare(b.issue.key, 'ko', { numeric: true }) || a.issue.id.localeCompare(b.issue.id);
  });
  return summary;
}

/** Text that states the deadline position in words, so it does not rely on colour. */
export function scheduleTimingLabel(daysLeft: number | null): string {
  if (daysLeft === null) return '마감 미정';
  if (daysLeft < 0) return `${-daysLeft}일 지남`;
  if (daysLeft === 0) return '오늘 마감';
  return `${daysLeft}일 남음`;
}

const shortDate = (value: string) => `${Number(value.slice(5, 7))}.${Number(value.slice(8, 10))}`;

/** Compact "M.D – M.D" range; a lone due date reads "마감 M.D". */
export function formatScheduleRange({ startDate, endDate, deadline }: Pick<ProjectScheduleItem, 'startDate' | 'endDate' | 'deadline'>): string {
  if (startDate && endDate) return startDate === endDate ? shortDate(startDate) : `${shortDate(startDate)} – ${shortDate(endDate)}`;
  if (startDate) return `${shortDate(startDate)} 시작`;
  if (endDate) return `${shortDate(endDate)} 종료`;
  return deadline ? `마감 ${shortDate(deadline)}` : '';
}
