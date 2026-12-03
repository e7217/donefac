'use client';

import { useId, useMemo, useState } from 'react';
import { STATUS, type FeatureProps, type ReportStatusDuration } from '../../shared/types';
import { Button } from '@/src/components/ui/button';
import { NativeSelect } from '@/src/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { cn } from '@/src/lib/utils';
import { REPORT_CARD, REPORT_H2, REPORT_ISSUE_LINK, REPORT_MISSING_ISSUE, REPORT_NO_ROWS, REPORT_PAGINATION, REPORT_ROW, REPORT_STATUS,
  REPORT_SWATCH, REPORT_TABLE, REPORT_TD, REPORT_TH } from './report-styles';

const pageSize = 25;

function distinctStatusLabels(statuses: ReadonlyMap<string, string>) {
  const counts = new Map<string, number>();
  for (const label of statuses.values()) counts.set(label, (counts.get(label) ?? 0) + 1);
  return new Map([...statuses].map(([id, label]) => [id, (counts.get(label) ?? 0) > 1 ? `${label} (${id})` : label]));
}

export function reportDuration(hours: number | null): string {
  if (hours === null) return '표본 없음';
  if (hours > 0 && hours < 1 / 60) return '1분 미만';
  return hours > 0 && hours < 1
    ? `${(hours * 60).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}분`
    : `${hours.toLocaleString('ko-KR', { maximumFractionDigits: 2 })}시간`;
}

export function StatusDurationReport({ data, report, projectId, frozen, openIssue, formatTime }: {
  data: FeatureProps['data'];
  report: ReportStatusDuration;
  projectId: string;
  frozen: boolean;
  openIssue: FeatureProps['openIssue'];
  formatTime: (value: string) => string;
}) {
  const headingId = useId();
  const queueHeadingId = useId();
  const [status, setStatus] = useState<{ id: string; label: string } | null>(null);
  const [offset, setOffset] = useState(0);
  const activeIds = useMemo(() => new Set(data.issues.filter(issue => issue.projectId === projectId).map(issue => issue.id)), [data.issues, projectId]);
  const options = new Map(report.openIssues.map(issue => [issue.statusId, issue.statusLabel]));
  if (status && !options.has(status.id)) options.set(status.id, status.label);
  const currentLabels = distinctStatusLabels(options);
  const periodLabels = distinctStatusLabels(new Map(report.completedVisits.map(visit => [visit.statusId, visit.statusLabel])));
  const rows = status ? report.openIssues.filter(issue => issue.statusId === status.id) : report.openIssues;
  const start = Math.min(offset, Math.max(0, Math.floor((rows.length - 1) / pageSize) * pageSize));

  return <section className={cn(REPORT_CARD, 'my-[1.2rem] p-[clamp(0.85rem,3vw,1.3rem)]')} aria-labelledby={headingId}>
    <header>
      <h2 id={headingId} className={REPORT_H2}>상태별 체류 시간</h2>
      <p className="mt-[0.35rem] mb-[0.7rem] leading-normal text-fg-secondary">선택 기간에 해당 상태에서 나간 업무를 집계합니다. 유형과 담당자는 전이 직전 값이며, 진입과 이탈을 모두 관측한 경과 시간으로 중앙값을 계산합니다. 야간과 휴무도 포함합니다.</p>
    </header>
    {report.completedVisits.length ? <Table aria-label="선택 기간의 상태별 기록" containerClassName="min-w-0 overflow-auto" className={REPORT_TABLE}>
      <TableHeader>
        <TableRow className={REPORT_ROW}><TableHead scope="col" className={REPORT_TH}>상태</TableHead><TableHead scope="col" className={REPORT_TH}>중앙값</TableHead>
          <TableHead scope="col" className={REPORT_TH}>최장</TableHead><TableHead scope="col" className={REPORT_TH}>관측 표본</TableHead>
          <TableHead scope="col" className={REPORT_TH}>진입 시점 미관측</TableHead></TableRow>
      </TableHeader>
      <TableBody>{report.completedVisits.map(visit => <TableRow className={REPORT_ROW} key={visit.statusId}>
        <TableHead scope="row" className={cn(REPORT_TH, 'min-w-28 whitespace-normal [overflow-wrap:anywhere]')}>
          <strong className="text-fg-primary">{periodLabels.get(visit.statusId)}</strong>
          {visit.statusLabel !== STATUS[visit.category].label && <small className="block font-normal">{STATUS[visit.category].label}</small>}
        </TableHead>
        <TableCell className={REPORT_TD}>{reportDuration(visit.medianHours)}</TableCell>
        <TableCell className={REPORT_TD}>{reportDuration(visit.maxHours)}</TableCell>
        <TableCell className={REPORT_TD}>{visit.samples.toLocaleString()}회</TableCell>
        <TableCell className={REPORT_TD}>{visit.unknownEntries.toLocaleString()}회</TableCell>
      </TableRow>)}</TableBody>
    </Table> : <p className={REPORT_NO_ROWS}>선택 기간에 관측된 상태 전이가 없습니다.</p>}
    <section className="mt-[1.2rem] border-t border-border-default pt-4" aria-labelledby={queueHeadingId}>
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-[0.55rem]">
        <div>
          <h3 id={queueHeadingId} className="m-0 text-md">현재 상태에 머무는 업무</h3>
          <p>{frozen ? '보관 당시' : '보고서 조회 시점의'} 미완료 업무입니다. 선택 기간과 관계없이 오래 머문 순서로 표시합니다.</p>
        </div>
        {options.size > 0 && <label className="grid max-w-full min-w-[min(100%,9rem)] gap-[0.3rem] text-sm max-[560px]:w-full">상태
          <NativeSelect wrapperClassName="w-full" aria-label="현재 체류 상태 필터" value={status?.id ?? ''} onChange={event => {
            const id = event.target.value;
            const label = options.get(id);
            setStatus(label === undefined ? null : { id, label });
            setOffset(0);
          }}>
            <option value="">모든 상태</option>
            {[...currentLabels].sort(([a, aLabel], [b, bLabel]) => aLabel.localeCompare(bLabel, 'ko-KR') || a.localeCompare(b)).map(([id, label]) =>
              <option value={id} key={id}>{label}</option>)}
          </NativeSelect>
        </label>}
      </header>
      {rows.length ? <ul className="mt-[0.7rem] mb-0 list-none p-0" aria-label="체류 중인 업무 목록">
        {rows.slice(start, start + pageSize).map(issue => <li key={issue.issueId}
          className="grid grid-cols-[minmax(0,2fr)_minmax(0,0.8fr)_minmax(0,1.1fr)] items-center gap-x-4 gap-y-[0.6rem] border-b border-border-subtle py-[0.73rem] [overflow-wrap:anywhere] max-[560px]:grid-cols-2 max-[560px]:[&>:first-child]:col-span-full">
          {activeIds.has(issue.issueId) ? <button type="button" className={REPORT_ISSUE_LINK} aria-label={`${issue.key} ${issue.title}`} onClick={() => openIssue(issue.issueId)}>
            <strong>{issue.key}</strong><span>{issue.title}</span>
          </button> : <span className={REPORT_MISSING_ISSUE}><strong>{issue.key}</strong><span>{issue.title}</span><small>현재 열 수 없는 업무</small></span>}
          <span className={cn(REPORT_STATUS, 'whitespace-normal')}><i className={REPORT_SWATCH} style={{ background: STATUS[issue.category].color }} />{currentLabels.get(issue.statusId)}</span>
          <div className="grid gap-[0.18rem] text-end tabular-nums [&_small]:text-sm [&_small]:text-fg-secondary">
            {issue.enteredAt !== null && issue.elapsedHours !== null ? <>
              <strong>{reportDuration(issue.elapsedHours)}</strong>
              <small>진입 {formatTime(issue.enteredAt)}</small>
            </> : <small>진입 시점 미관측</small>}
          </div>
        </li>)}
      </ul> : <p className={REPORT_NO_ROWS}>{status ? '선택한 상태에 머무는 업무가 없습니다.' : '조건에 맞는 미완료 업무가 없습니다.'}</p>}
      {rows.length > pageSize && <div className={REPORT_PAGINATION}>
        <span>{start + 1}–{Math.min(start + pageSize, rows.length)} / {rows.length}</span>
        <Button type="button" variant="ghost" aria-label="체류 업무 이전 페이지" disabled={start === 0}
          onClick={() => setOffset(Math.max(0, start - pageSize))}>이전</Button>
        <Button type="button" variant="ghost" aria-label="체류 업무 다음 페이지" disabled={start + pageSize >= rows.length}
          onClick={() => setOffset(start + pageSize)}>다음</Button>
      </div>}
    </section>
  </section>;
}
