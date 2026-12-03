import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test';
import type { AutomaticSchedulePreview, Issue, ScheduleChange, SchedulePreview, WorkspaceSnapshot } from '../../shared/types';
import { expectTabContained } from './gantt-link-review';

type Dates = readonly [string, string];
type ApplyResult = { undoId: string; updated: Issue[] };

async function workspace(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/workspace');
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

function nextWorkweek() {
  const today = new Date();
  return (offset: number) => {
    const date = new Date(today);
    date.setUTCDate(today.getUTCDate() + (1 - today.getUTCDay() + 7) % 7 + 7 + offset);
    return date.toISOString().slice(0, 10);
  };
}

async function makeCascade(request: APIRequestContext, created: Issue[], { showUnrelatedInAnchorSearch = false } = {}) {
  const { projects: [project] } = await workspace(request);
  const date = nextWorkweek();
  const prefix = `간트 후행 ${randomUUID()}`;
  async function issue(title: string, [startDate, endDate]: Dates): Promise<Issue> {
    const response = await request.post('/api/issues', { data: { projectId: project.id, title: `${prefix} ${title}`, startDate, endDate } });
    expect(response.status(), await response.text()).toBe(201);
    const saved = await response.json() as Issue;
    created.push(saved);
    return saved;
  }
  const anchor = await issue('기준 업무', [date(0), date(1)]);
  const successor = await issue('직접 후행 업무', [date(2), date(3)]);
  const last = await issue('두 번째 후행 업무', [date(4), date(4)]);
  const unrelated = await issue(showUnrelatedInAnchorSearch ? '기준 업무와 연결 없는 업무' : '연결 없는 업무', [date(1), date(2)]);
  for (const [from, to] of [[anchor, successor], [successor, last]]) {
    const link = await request.post('/api/dependencies', {
      data: { predecessorId: from.id, successorId: to.id, type: 'FS', lagDays: 0 },
    });
    expect(link.status(), await link.text()).toBe(201);
  }
  return { project, date, anchor, successor, last, unrelated };
}

async function removeIssues(request: APIRequestContext, created: Issue[]) {
  for (const issue of [...created].reverse()) {
    const response = await request.delete(`/api/issues/${issue.id}`);
    if (!response.ok()) continue;
    const { trashEntryId } = await response.json() as { trashEntryId: string };
    await request.delete(`/api/trash/${trashEntryId}`);
  }
}

function storedDates(request: APIRequestContext, issues: Issue[]) {
  return async () => {
    const stored = new Map((await workspace(request)).issues.map(issue => [issue.id, issue]));
    return issues.map(issue => {
      const value = stored.get(issue.id);
      expect(value, issue.key).toBeDefined();
      return { id: issue.id, startDate: value!.startDate, endDate: value!.endDate, version: value!.version };
    });
  };
}

function expectedDates(issues: Issue[], dates: Dates[], versionStep: number) {
  return issues.map((issue, index) => dates[index] ? {
    id: issue.id, startDate: dates[index][0], endDate: dates[index][1], version: issue.version + versionStep,
  } : { id: issue.id, startDate: issue.startDate, endDate: issue.endDate, version: issue.version });
}

function changesOf(changes: ScheduleChange[]) {
  return changes.map(({ id, fromStart, fromEnd, toStart, toEnd }) => ({ id, fromStart, fromEnd, toStart, toEnd }));
}

function expectedChanges(issues: Issue[], dates: Dates[]) {
  return issues.slice(0, dates.length).map((issue, index) => ({
    id: issue.id, fromStart: issue.startDate, fromEnd: issue.endDate, toStart: dates[index][0], toEnd: dates[index][1],
  }));
}

function responseAt(page: Page, path: string, method = 'POST') {
  return page.waitForResponse(value => new URL(value.url()).pathname === `/api/schedule/${path}` && value.request().method() === method);
}

async function payload<T>(response: Response, status = 200): Promise<T> {
  expect(response.status(), await response.text()).toBe(status);
  return response.json();
}

async function openChart(page: Page, anchor: Issue, hidden: Issue[], date: string) {
  await page.setViewportSize({ width: 360, height: 820 });
  await page.goto(`/#/${anchor.projectId}/gantt`);
  await page.getByLabel('간트 업무 검색', { exact: true }).fill(anchor.title);
  await page.getByLabel('간트 표시 시작일', { exact: true }).fill(date);
  const chart = page.getByRole('region', { name: '간트 차트', exact: true });
  for (const issue of hidden) await expect(chart.locator(`[data-issue-id="${issue.id}"]`)).toHaveCount(0);
  return {
    chart,
    dateInput: chart.getByLabel(`${anchor.key} 종료일`, { exact: true }),
    inlineReview: chart.getByRole('button', { name: `${anchor.key} 후행 일정 검토`, exact: true }),
    modal: page.getByRole('dialog', { name: '후행 일정 미리보기', exact: true }),
    undo: page.getByRole('button', { name: '되돌리기', exact: true }),
  };
}

function trackScheduleRequests(page: Page) {
  const requests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.startsWith('/api/schedule/')) requests.push(path);
  });
  return requests;
}

test('360px에서 선택한 두 일정과 숨겨진 공유 후행을 옮기고 한 번에 되돌린다', async ({ page, request }) => {
  test.setTimeout(60_000);
  const { projects: [project] } = await workspace(request);
  const date = nextWorkweek();
  const prefix = `선택 일정 이동 ${randomUUID()}`;
  const created: Issue[] = [];
  async function createIssue(title: string, start: number, end: number) {
    const response = await request.post('/api/issues', { data: {
      projectId: project.id, title, startDate: date(start), endDate: date(end),
    } });
    expect(response.status(), await response.text()).toBe(201);
    const issue = await response.json() as Issue;
    created.push(issue);
    return issue;
  }

  try {
    const first = await createIssue(`${prefix} 첫 선행 업무`, 0, 1);
    const second = await createIssue(`${prefix} 둘째 선행 업무`, 1, 2);
    const shared = await createIssue(`${first.key}와 ${second.key}의 공유 후행`, 3, 4);
    const next = await createIssue(`${shared.key}의 직접 후행`, 7, 7);
    const slack = await createIssue(`${shared.key}의 여유가 있는 후행`, 11, 11);
    const unrelated = await createIssue(`${first.key}와 연결되지 않은 업무`, 2, 3);
    for (const [from, to] of [[first, shared], [second, shared], [shared, next], [shared, slack]]) {
      const response = await request.post('/api/dependencies', { data: {
        predecessorId: from.id, successorId: to.id, type: 'FS', lagDays: 0,
      } });
      expect(response.status(), await response.text()).toBe(201);
    }
    const shifted: Dates[] = [[date(3), date(4)], [date(4), date(7)], [date(8), date(9)], [date(10), date(10)]];
    const original: Dates[] = [[date(0), date(1)], [date(1), date(2)], [date(3), date(4)], [date(7), date(7)]];
    const stored = storedDates(request, created);
    const initial = await stored();

    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`/#/${project.id}/gantt`);
    await page.getByLabel('간트 업무 검색', { exact: true }).fill(prefix);
    await page.getByLabel('간트 표시 시작일', { exact: true }).fill(date(0));
    const chart = page.getByRole('region', { name: '간트 차트', exact: true });
    for (const hidden of [shared, next, slack, unrelated]) {
      await expect(chart.locator(`[data-issue-id="${hidden.id}"]`)).toHaveCount(0);
    }
    for (const issue of [first, second]) await chart.getByRole('checkbox', { name: `${issue.key} 선택`, exact: true }).check();
    const shift = page.getByRole('button', { name: '2개 일정 이동', exact: true });
    const includeSuccessors = page.getByRole('checkbox', { name: '후행 업무도 함께 조정', exact: true });
    const review = page.getByRole('button', { name: '변경 미리보기', exact: true });
    const dialog = page.getByRole('dialog', { name: '일정 변경 미리보기', exact: true });
    const reviewRow = (issue: Issue) => dialog.getByRole('row').filter({ hasText: issue.title });
    const posts = trackScheduleRequests(page);

    await shift.click();
    await expect(includeSuccessors).not.toBeChecked();
    await page.getByRole('spinbutton', { name: '이동 일수', exact: true }).fill('3');
    await page.getByRole('checkbox', { name: '근무일 기준', exact: true }).check();
    const previewDateOnly = responseAt(page, 'manual-preview');
    await review.click();
    const dateOnlyResponse = await previewDateOnly;
    const baseInput = { issueIds: expect.arrayContaining([first.id, second.id]), days: 3, workingDays: true,
      expectedProjects: expect.arrayContaining([first, second].map(({ id, projectId }) => ({ id, projectId }))) };
    expect(dateOnlyResponse.request().postDataJSON()).toEqual(baseInput);
    expect(dateOnlyResponse.request().postDataJSON().issueIds).toHaveLength(2);
    const dateOnly = await payload<SchedulePreview>(dateOnlyResponse);
    expect(changesOf(dateOnly.changes)).toEqual(expect.arrayContaining(expectedChanges(created, shifted.slice(0, 2))));
    expect(dateOnly.changes).toHaveLength(2);
    await expect(reviewRow(shared)).toHaveCount(0);
    await dialog.getByRole('button', { name: '취소', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(await stored()).toEqual(initial);

    await shift.click();
    await includeSuccessors.check();
    const previewBoth = responseAt(page, 'manual-preview');
    await review.click();
    const combinedResponse = await previewBoth;
    expect(combinedResponse.request().postDataJSON()).toEqual({ ...baseInput, rescheduleSuccessors: true });
    expect(combinedResponse.request().postDataJSON().issueIds).toHaveLength(2);
    const combined = await payload<SchedulePreview>(combinedResponse);
    expect(combined.previewId).toBeTruthy();
    expect(combined.previewId).not.toBe(dateOnly.previewId);
    expect(combined.blocking ?? []).toEqual([]);
    expect(changesOf(combined.changes)).toEqual(expect.arrayContaining(expectedChanges(created, shifted)));
    expect(combined.changes).toHaveLength(shifted.length);
    for (const [issue, dates] of [[shared, shifted[2]], [next, shifted[3]]] as const) {
      await expect(reviewRow(issue)).toHaveCount(1);
      await expect(reviewRow(issue).getByText('후행 조정', { exact: true })).toBeVisible();
      await expect(reviewRow(issue).locator('.gantt-new-dates')).toHaveText(dates.join(''));
    }
    for (const untouched of [slack, unrelated]) await expect(reviewRow(untouched)).toHaveCount(0);
    expect(await stored()).toEqual(initial);

    const applyResponse = responseAt(page, 'manual-apply');
    await dialog.getByRole('button', { name: '변경 적용', exact: true }).click();
    const application = await applyResponse;
    expect(application.request().postDataJSON()).toEqual({ previewId: combined.previewId });
    const applied = await payload<ApplyResult>(application);
    expect(applied.updated.map(issue => issue.id).sort()).toEqual([first.id, second.id, shared.id, next.id].sort());
    expect(await stored()).toEqual(expectedDates(created, shifted, 1));
    await expect(dialog).toHaveCount(0);
    await expect(chart.getByLabel(`${second.key} 종료일`, { exact: true })).toHaveValue(date(7));

    const undoResponse = responseAt(page, 'undo');
    await page.getByRole('button', { name: '되돌리기', exact: true }).click();
    const undone = await undoResponse;
    expect(undone.request().postDataJSON()).toEqual({ undoId: applied.undoId });
    await payload(undone);
    expect(await stored()).toEqual(expectedDates(created, original, 2));
    await expect(chart.getByLabel(`${second.key} 종료일`, { exact: true })).toHaveValue(date(2));
    expect(posts).toEqual(['/api/schedule/manual-preview', '/api/schedule/manual-preview', '/api/schedule/manual-apply', '/api/schedule/undo']);
  } finally { await removeIssues(request, created); }
});

test('360px 막대와 일정 이동에서 다른 프로젝트의 후행을 검토하고 주변 날짜 초안을 유지한다', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { projects: [project, receivingProject] } = await workspace(request);
  const date = nextWorkweek(), prefix = `프로젝트 간 이동 ${randomUUID().slice(0, 7)}`;
  const created: Issue[] = [];
  async function create(title: string, projectId: string, start: number, end: number) {
    const response = await request.post('/api/issues', { data: { projectId, title, startDate: date(start), endDate: date(end) } });
    expect(response.status(), await response.text()).toBe(201);
    const issue = await response.json() as Issue;
    created.push(issue);
    return issue;
  }

  try {
    const anchor = await create(`${prefix} 기준`, project.id, 0, 1);
    const successor = await create(`${prefix} 다른 프로젝트`, receivingProject.id, 2, 3);
    const elsewhere = await create(`${prefix} 다른 초안`, project.id, 4, 4);
    const linked = await request.post(`/api/issues/${anchor.id}/relations`, {
      data: { type: 'blocks', direction: 'outgoing', otherIssueId: successor.id },
    });
    expect(linked.status(), await linked.text()).toBe(201);
    const stored = storedDates(request, created);
    const original = await stored();

    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`/#/${project.id}/gantt`);
    await page.getByLabel('간트 업무 검색', { exact: true }).fill(prefix);
    await page.getByLabel('간트 표시 시작일', { exact: true }).fill(date(-1));
    const chart = page.getByRole('region', { name: '간트 차트', exact: true });
    const dialog = page.getByRole('dialog', { name: '일정 변경 미리보기', exact: true });
    const crossReview = dialog.getByRole('button', { name: '프로젝트 간 일정 검토', exact: true });
    const bar = chart.getByRole('button', { name: `${anchor.key} 일정 이동`, exact: true });
    await bar.scrollIntoViewIfNeeded();
    const box = await bar.boundingBox();
    if (!box) throw new Error('The selected schedule bar must have a visible position.');
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const dragPreview = responseAt(page, 'manual-preview');
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x + 32, center.y, { steps: 5 });
    await page.mouse.up();
    const dragged = await dragPreview;
    expect(dragged.request().postDataJSON()).toMatchObject({ issueIds: [anchor.id], days: 1,
      expectedProjects: [{ id: anchor.id, projectId: anchor.projectId }] });
    await payload<SchedulePreview>(dragged);
    const teamPreview = responseAt(page, 'team-follow-up-preview');
    await crossReview.click();
    const handoff = await payload<AutomaticSchedulePreview>(await teamPreview);
    expect(handoff.teamFollowUp?.anchorChange).toMatchObject({ id: anchor.id, startDate: date(1), endDate: date(2) });
    const teamDialog = page.getByRole('dialog', { name: '프로젝트 간 후행 일정 검토', exact: true });
    await teamDialog.getByRole('button', { name: '돌아가기', exact: true }).click();
    await expect(crossReview).toBeFocused();
    await dialog.getByRole('button', { name: '취소', exact: true }).click();
    expect(await stored()).toEqual(original);

    const draft = chart.getByLabel(`${elsewhere.key} 종료일`, { exact: true });
    const anchorDraft = chart.getByLabel(`${anchor.key} 시작일`, { exact: true });
    await draft.fill(date(7));
    await anchorDraft.fill(date(1));
    await chart.getByRole('checkbox', { name: `${anchor.key} 선택`, exact: true }).check();
    await page.getByRole('button', { name: '1개 일정 이동', exact: true }).click();
    const shift = page.locator('#gantt-shift-form');
    await expect(shift).toContainText('저장된 날짜를 기준으로 이동합니다.');
    await shift.getByRole('spinbutton', { name: '이동 일수', exact: true }).fill('2');
    await shift.getByRole('checkbox', { name: '근무일 기준', exact: true }).uncheck();
    await shift.getByRole('checkbox', { name: '후행 업무도 함께 조정', exact: true }).check();
    await shift.getByRole('checkbox', { name: '프로젝트 간 차단 포함', exact: true }).check();
    const submission = responseAt(page, 'manual-preview');
    await shift.getByRole('button', { name: '변경 미리보기', exact: true }).click();
    const response = await submission;
    expect(response.request().postDataJSON()).toEqual({ issueIds: [anchor.id], days: 2, workingDays: false,
      expectedProjects: [{ id: anchor.id, projectId: anchor.projectId }],
      rescheduleSuccessors: true, includeTeamBlockers: true });
    const combined = await payload<SchedulePreview>(response);
    const moved: Dates[] = [[date(2), date(3)], [date(4), date(7)]];
    expect(combined.previewId).toBeTruthy();
    expect(changesOf(combined.changes)).toEqual(expect.arrayContaining(expectedChanges(created, moved)));
    expect(combined.changes).toHaveLength(2);
    await expect(dialog.getByRole('row').filter({ hasText: successor.title })).toContainText(receivingProject.name);
    await expect(draft).toHaveValue(date(7));
    expect(await stored()).toEqual(original);

    const applying = responseAt(page, 'manual-apply');
    await dialog.getByRole('button', { name: '변경 적용', exact: true }).click();
    const applied = await payload<ApplyResult>(await applying);
    expect(applied.updated.map(({ id }) => id).sort()).toEqual([anchor.id, successor.id].sort());
    await expect(dialog).toHaveCount(0);
    await expect(draft).toHaveValue(date(7));
    await expect(anchorDraft).toHaveValue(date(1));
    expect(await stored()).toEqual(expectedDates(created, moved, 1));
    const undoing = responseAt(page, 'undo');
    await page.getByRole('button', { name: '되돌리기', exact: true }).click();
    await payload(await undoing);
    expect(await stored()).toEqual(expectedDates(created, [[date(0), date(1)], [date(2), date(3)]], 2));
    await expect(draft).toHaveValue(date(7));
    await expect(anchorDraft).toHaveValue(date(1));
  } finally { await removeIssues(request, created); }
});

test('360px에서 날짜 초안을 보존하며 숨겨진 두 단계의 후행 일정을 함께 적용하고 한 번에 되돌린다', async ({ page, request }) => {
  test.setTimeout(60_000);
  const created: Issue[] = [];
  try {
    const { date, anchor, successor, last, unrelated } = await makeCascade(request, created);
    const proposed: Dates[] = [[date(0), date(3)], [date(4), date(7)], [date(8), date(8)]];
    const original: Dates[] = [[date(0), date(1)], [date(2), date(3)], [date(4), date(4)]];
    const stored = storedDates(request, created);
    const { dateInput, inlineReview, modal, undo } = await openChart(page, anchor, [successor, last, unrelated], date(-1));
    const scheduleRequests = trackScheduleRequests(page);
    await dateInput.fill(date(3));
    const firstPreview = responseAt(page, 'auto-preview');
    await inlineReview.click();
    const first = await payload<AutomaticSchedulePreview>(await firstPreview);
    expect(first.blocking).toEqual([]);
    expect(changesOf(first.changes)).toEqual(expectedChanges(created, proposed));
    await expect(modal).toBeVisible();
    for (const issue of [anchor, successor, last]) await expect(modal.getByText(issue.title, { exact: true })).toBeVisible();
    expect(scheduleRequests).toEqual(['/api/schedule/auto-preview']);
    expect(await stored()).toEqual(expectedDates(created, [], 0));
    await expectTabContained(page, modal);
    expect(scheduleRequests).toEqual(['/api/schedule/auto-preview']);

    await modal.getByRole('button', { name: '돌아가기', exact: true }).click();
    await expect(modal).toHaveCount(0);
    await expect(dateInput).toHaveValue(date(3));
    await expect(inlineReview).toBeFocused();
    expect(await stored()).toEqual(expectedDates(created, [], 0));
    const recheck = responseAt(page, 'auto-preview');
    await inlineReview.press('Enter');
    const proposal = await payload<AutomaticSchedulePreview>(await recheck);
    expect(proposal.previewId).not.toBe(first.previewId);
    expect(changesOf(proposal.changes)).toEqual(expectedChanges(created, proposed));

    const appliedResponse = responseAt(page, 'auto-apply');
    await modal.getByRole('button', { name: '함께 적용', exact: true }).click();
    const applied = await payload<ApplyResult>(await appliedResponse);
    expect(applied.updated.map(issue => issue.id)).toEqual([anchor.id, successor.id, last.id]);
    expect(await stored()).toEqual(expectedDates(created, proposed, 1));
    await expect(modal).toHaveCount(0);
    await expect(dateInput).toHaveValue(date(3));

    const undoResponse = responseAt(page, 'undo');
    await undo.click();
    const undone = await undoResponse;
    expect(undone.request().postDataJSON()).toEqual({ undoId: applied.undoId });
    await payload(undone);
    expect(await stored()).toEqual(expectedDates(created, original, 2));
    await expect(dateInput).toHaveValue(date(1));
    expect(scheduleRequests).toEqual(['/api/schedule/auto-preview', '/api/schedule/auto-preview', '/api/schedule/auto-apply', '/api/schedule/undo']);
  } finally { await removeIssues(request, created); }
});

test('360px 막대 조정에서 잃어버린 적용 응답을 확인하고 중복 변경 없이 한 번에 되돌린다', async ({ page, request }) => {
  test.setTimeout(60_000);
  const created: Issue[] = [];
  try {
    const { date, anchor, successor, last, unrelated } = await makeCascade(request, created);
    const proposed: Dates[] = [[date(0), date(2)], [date(3), date(4)], [date(7), date(7)]];
    const original: Dates[] = [[date(0), date(1)], [date(2), date(3)], [date(4), date(4)]];
    const stored = storedDates(request, created);
    const { chart, modal, undo } = await openChart(page, anchor, [successor, last, unrelated], date(-1));
    const scheduleRequests = trackScheduleRequests(page);
    const resize = chart.getByRole('button', { name: `${anchor.key} 종료일 조정`, exact: true });
    await resize.press('ArrowRight');
    const preview = page.getByRole('dialog', { name: '일정 변경 미리보기', exact: true });
    await expect(preview.locator('.gantt-new-dates')).toContainText(date(2));
    const calculation = responseAt(page, 'auto-preview');
    await preview.getByRole('button', { name: '후행 일정 검토', exact: true }).click();
    const proposal = await payload<AutomaticSchedulePreview>(await calculation);
    expect(proposal.blocking).toEqual([]);
    expect(changesOf(proposal.changes)).toEqual(expectedChanges(created, proposed));
    expect(await stored()).toEqual(expectedDates(created, [], 0));

    let lostResult: ApplyResult | null = null;
    await page.route('**/api/schedule/auto-apply', async route => {
      const applied = await route.fetch();
      expect(applied.status(), await applied.text()).toBe(200);
      lostResult = await applied.json() as ApplyResult;
      await route.abort('failed');
    }, { times: 1 });
    await modal.getByRole('button', { name: '함께 적용', exact: true }).click();
    const recovery = modal.getByRole('button', { name: '적용 결과 다시 확인', exact: true });
    await expect(recovery).toBeVisible();
    expect(await stored()).toEqual(expectedDates(created, proposed, 1));
    const confirmation = responseAt(page, `auto-result/${proposal.previewId}`, 'GET');
    await recovery.click();
    const recovered = await payload<ApplyResult>(await confirmation);
    expect(recovered).toEqual(lostResult);
    expect(await stored()).toEqual(expectedDates(created, proposed, 1));
    await expect(modal).toHaveCount(0);
    await expect(preview).toHaveCount(0);

    const undoResponse = responseAt(page, 'undo');
    await undo.click();
    const undone = await undoResponse;
    expect(undone.request().postDataJSON()).toEqual({ undoId: recovered.undoId });
    await payload(undone);
    expect(await stored()).toEqual(expectedDates(created, original, 2));
    expect(scheduleRequests).toEqual(['/api/schedule/manual-preview', '/api/schedule/auto-preview', '/api/schedule/auto-apply', '/api/schedule/undo']);
  } finally { await removeIssues(request, created); }
});

test('차트에서 완성한 날짜를 숨은 후행 일정과 저장하면 해당 행의 초안만 정리한다', async ({ page, request }) => {
  test.setTimeout(60_000);
  const created: Issue[] = [];
  try {
    const { date, anchor, successor, last, unrelated } = await makeCascade(request, created, { showUnrelatedInAnchorSearch: true });
    const original: Dates[] = [[date(0), date(1)], [date(2), date(3)], [date(4), date(4)]];
    const proposed: Dates[] = [[date(1), date(3)], [date(4), date(7)], [date(8), date(8)]];
    const stored = storedDates(request, created);
    const { chart, modal, undo } = await openChart(page, anchor, [successor, last], date(-1));
    const anchorStart = chart.getByLabel(`${anchor.key} 시작일`, { exact: true });
    const anchorEnd = chart.getByLabel(`${anchor.key} 종료일`, { exact: true });
    const unrelatedEnd = chart.getByLabel(`${unrelated.key} 종료일`, { exact: true });
    const saveDate = (issue: Issue) => chart.getByRole('button', { name: `${issue.key} 날짜 저장`, exact: true });
    const preview = page.getByRole('dialog', { name: '일정 변경 미리보기', exact: true });
    const posts = trackScheduleRequests(page);

    await unrelatedEnd.fill(date(4));
    await anchorStart.fill(date(1));
    await chart.getByRole('button', { name: `${anchor.key} 차트에서 날짜 선택`, exact: true }).press('Enter');
    const manualPreview = responseAt(page, 'manual-preview');
    await chart.getByRole('button', { name: `${anchor.key} ${date(3)} 선택`, exact: true }).click();
    const manual = await manualPreview;
    expect(manual.request().postDataJSON()).toEqual({ changes: [
      { id: anchor.id, expectedVersion: anchor.version, startDate: date(1), endDate: date(3) },
    ] });
    await payload<SchedulePreview>(manual);

    const calculation = responseAt(page, 'auto-preview');
    await preview.getByRole('button', { name: '후행 일정 검토', exact: true }).click();
    const proposal = await payload<AutomaticSchedulePreview>(await calculation);
    expect(proposal.blocking).toEqual([]);
    expect(changesOf(proposal.changes)).toEqual(expectedChanges(created, proposed));
    expect(await stored()).toEqual(expectedDates(created, [], 0));

    const appliedResponse = responseAt(page, 'auto-apply');
    await modal.getByRole('button', { name: '함께 적용', exact: true }).click();
    const applied = await payload<ApplyResult>(await appliedResponse);
    expect(applied.updated.map(issue => issue.id)).toEqual([anchor.id, successor.id, last.id]);
    expect(await stored()).toEqual(expectedDates(created, proposed, 1));
    await expect(modal).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await expect(anchorStart).toHaveValue(date(1));
    await expect(anchorEnd).toHaveValue(date(3));
    await expect(saveDate(anchor)).toHaveCount(0);
    await expect(saveDate(unrelated)).toBeVisible();
    await expect(unrelatedEnd).toHaveValue(date(4));

    await undo.click();
    await expect.poll(stored).toEqual(expectedDates(created, original, 2));
    await expect(anchorStart).toHaveValue(date(0));
    await expect(anchorEnd).toHaveValue(date(1));
    await expect(unrelatedEnd).toHaveValue(date(4));
    expect(posts).toEqual(['/api/schedule/manual-preview', '/api/schedule/auto-preview', '/api/schedule/auto-apply', '/api/schedule/undo']);
  } finally { await removeIssues(request, created); }
});

test('후행 업무가 다른 곳에서 수정되면 전체 적용을 거절하고 날짜 초안으로 돌아간다', async ({ page, request }) => {
  test.setTimeout(60_000);
  const created: Issue[] = [];
  try {
    const { date, anchor, successor, last, unrelated } = await makeCascade(request, created);
    const stored = storedDates(request, created);
    const { dateInput, inlineReview, modal } = await openChart(page, anchor, [successor, last, unrelated], date(-1));
    const scheduleRequests = trackScheduleRequests(page);
    await dateInput.fill(date(3));
    const calculation = responseAt(page, 'auto-preview');
    await inlineReview.click();
    const proposal = await payload<AutomaticSchedulePreview>(await calculation);
    expect(proposal.blocking).toEqual([]);

    const remoteChange = await request.patch(`/api/issues/${last.id}`, {
      data: { expectedVersion: last.version, title: `${last.title} 동시 수정` },
    });
    expect(remoteChange.ok(), await remoteChange.text()).toBeTruthy();
    const beforeApply = await stored();
    const application = responseAt(page, 'auto-apply');
    await modal.getByRole('button', { name: '함께 적용', exact: true }).click();
    const rejected = await application;
    expect(rejected.status(), await rejected.text()).toBe(409);
    expect(rejected.request().postDataJSON()).toEqual({ previewId: proposal.previewId });
    await expect(modal.getByRole('alert')).toBeVisible();
    await expect(modal.getByText(last.title, { exact: true })).toBeVisible();
    expect(await stored()).toEqual(beforeApply);

    await modal.getByRole('button', { name: '돌아가기', exact: true }).click();
    await expect(modal).toHaveCount(0);
    await expect(dateInput).toHaveValue(date(3));
    await expect(inlineReview).toBeFocused();
    expect(await stored()).toEqual(beforeApply);
    expect(scheduleRequests).toEqual(['/api/schedule/auto-preview', '/api/schedule/auto-apply']);
  } finally { await removeIssues(request, created); }
});
