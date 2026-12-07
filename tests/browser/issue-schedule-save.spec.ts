import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type APIResponse, type Locator, type Page, type Response } from '@playwright/test';
import { createCalendarMath } from '../../shared/calendar';
import { reservationLocalDateTime } from '../../shared/time-reservations';
import type { Issue, ProjectWorkflow, SchedulePreview, WorkCalendar, WorkspaceSnapshot } from '../../shared/types';
import { issueProperties, revealIssueProperty, setIssueProperty, waitIssueSaved } from './issue-detail-helpers';

test.use({ viewport: { width: 360, height: 820 } });

const button = (within: Page | Locator, name: string) => within.getByRole('button', { name, exact: true });
/** Opens a date property, enters `value` and applies it; a date change goes through the schedule review first. */
async function enterDate(page: Page, panel: Locator, name: string, value: string) {
  await (await revealIssueProperty(panel, name)).click();
  const picker = page.getByRole('dialog', { name: `${name} 선택`, exact: true });
  await picker.getByLabel(name, { exact: true }).fill(value);
  await button(picker, '적용').click();
}
const issuePath = (issue: Issue) => `/api/issues/${issue.id}`;
const reviewPath = (issue: Issue) => `${issuePath(issue)}/schedule-save-preview`;
const workspace = async (request: APIRequestContext) => read<WorkspaceSnapshot>(await request.get('/api/workspace'));

async function read<T>(response: APIResponse | Response, status = 200) {
  expect(response.status(), await response.text()).toBe(status);
  return await response.json() as T;
}

function responseAt(page: Page, path: string, method: 'POST' | 'PATCH') {
  return page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === method);
}

async function removeIssue(request: APIRequestContext, issue: Issue) {
  const removed = await request.delete(issuePath(issue));
  if (removed.ok()) await request.delete(`/api/trash/${(await removed.json()).trashEntryId}`);
}

test('검토한 티켓 저장의 응답이 끊긴 뒤 같은 변경 결과를 다시 확인한다', async ({ page, request }) => {
  test.setTimeout(80_000);
  const { projects: [project], users: [actor, peer] } = await workspace(request);
  const suffix = randomUUID().slice(0, 8);
  const issues: Issue[] = [];
  async function make(label: string, startDate: string, endDate: string) {
    const issue = await read<Issue>(await request.post('/api/issues', { data: {
      projectId: project.id, title: `${label} ${suffix}`, startDate, endDate,
    } }), 201);
    issues.push(issue);
    return issue;
  }
  try {
    const predecessor = await make('재확인 선행 업무', '2027-03-08', '2027-03-12');
    const ticket = await make('저장 결과 재확인 업무', '2027-03-18', '2027-03-23');
    await read(await request.post('/api/dependencies', { data: {
      predecessorId: predecessor.id, successorId: ticket.id, type: 'FS', lagDays: 0,
    } }), 201);
    await page.addInitScript(id => localStorage.setItem('donefac.actor', id), actor.id);
    await page.goto(`/#/${project.id}/issues?issue=${ticket.id}`);
    const panel = page.getByRole('dialog', { name: new RegExp(suffix) });
    const comment = '등록하지 않은 인수인계 메모';
    const title = `${ticket.title} 저장`;
    // The title saves on its own before the date; the comment stays an unsent draft.
    await panel.getByRole('textbox', { name: '제목', exact: true }).fill(title);
    await waitIssueSaved(panel);
    const titled = (await workspace(request)).issues.find(value => value.id === ticket.id)!;
    expect(titled).toMatchObject({ title, version: ticket.version + 1 });
    await panel.getByRole('textbox', { name: '댓글 내용', exact: true }).fill(comment);
    await enterDate(page, panel, '시작일', '2027-03-09');
    const review = page.getByRole('dialog', { name: '일정 변경 검토', exact: true });
    await expect(review).toContainText(predecessor.title);

    let firstInput: unknown;
    let saved: Issue | undefined;
    const patches: string[] = [];
    await page.route(`**${issuePath(ticket)}`, async route => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      const input = route.request().postData()!;
      patches.push(input);
      if (patches.length !== 1) return route.fallback();
      firstInput = JSON.parse(input);
      saved = await read<Issue>(await route.fetch());
      await route.abort('failed');
    });
    await button(review, '검토한 날짜로 저장').click();
    // A lost answer leaves the date row asking to check the same request again.
    const properties = await issueProperties(panel);
    const failure = properties.getByRole('alert').filter({ hasText: '저장 결과를 확인하지 못했습니다' });
    await expect(failure).toBeVisible();
    expect(firstInput).toMatchObject({ requestId: expect.any(String), schedulePreviewId: expect.any(String), startDate: '2027-03-09', expectedVersion: titled.version });
    expect(saved).toMatchObject({ version: titled.version + 1, startDate: '2027-03-09', title });

    const peerChange = await read<Issue>(await request.patch(issuePath(ticket), { headers: { 'X-Actor-Id': peer.id }, data: {
      expectedVersion: saved!.version, description: '같은 티켓에 남긴 팀원의 후속 변경',
    } }));
    const repeated = responseAt(page, issuePath(ticket), 'PATCH');
    await button(properties, '다시 시도').click();
    expect(await read<Issue>(await repeated)).toEqual(peerChange);
    expect(patches).toHaveLength(2);
    expect(patches[1]).toBe(patches[0]);
    await expect(failure).toHaveCount(0);
    await expect(await revealIssueProperty(panel, '시작일')).toHaveAccessibleName('시작일: 2027-03-09');
    await expect(panel.getByRole('textbox', { name: '제목', exact: true })).toHaveValue(title);
    await expect(panel.getByRole('textbox', { name: '댓글 내용', exact: true })).toHaveValue(comment);
    expect((await workspace(request)).issues.find(value => value.id === ticket.id)).toEqual(peerChange);
  } finally {
    for (const issue of issues.reverse()) await removeIssue(request, issue);
  }
});

test('360px 티켓 일반 저장에서 숨은 선행과 프로젝트 간 차단을 검토하고 최신 결과로 함께 저장한다', async ({ page, request }) => {
  test.setTimeout(85_000);
  const { projects: [project, other], users: [actor, peer] } = await workspace(request);
  const suffix = randomUUID().slice(0, 8);
  const created: Issue[] = [];
  const calendarPath = `/api/projects/${project.id}/calendar`;
  const priorCalendar = await read<WorkCalendar>(await request.get(calendarPath));
  let calendar: WorkCalendar | undefined;
  async function make(projectId: string, label: string, startDate: string, endDate: string) {
    const issue = await read<Issue>(await request.post('/api/issues', { data: {
      projectId, title: `${label} ${suffix}`, startDate, endDate, status: 'todo',
    } }), 201);
    created.push(issue);
    return issue;
  }
  async function live(issue: Issue) {
    return (await workspace(request)).issues.find(row => row.id === issue.id);
  }
  try {
    calendar = await read<WorkCalendar>(await request.patch(calendarPath, { data: {
      expectedVersion: priorCalendar.version, workingWeekdays: [1, 2, 3, 4, 5],
      exceptions: [{ date: '2027-03-15', isWorking: false, label: '후행 프로젝트 휴무' }],
    } }));
    const predecessor = await make(project.id, '검색 밖 선행 업무', '2027-03-08', '2027-03-10');
    const blocker = await make(other.id, '다른 프로젝트 차단 업무', '2027-03-08', '2027-03-12');
    const anchor = await make(project.id, '일반 저장 검토 업무', '2027-03-19', '2027-03-24');
    await read(await request.post('/api/dependencies', { data: {
      predecessorId: predecessor.id, successorId: anchor.id, type: 'FS', lagDays: 0,
    } }), 201);
    await read(await request.post(`${issuePath(blocker)}/relations`, { data: {
      otherIssueId: anchor.id, type: 'blocks', direction: 'outgoing',
    } }), 201);

    await page.addInitScript(id => localStorage.setItem('donefac.actor', id), actor.id);
    await page.goto(`/#/${project.id}/teamboard?${new URLSearchParams({ boardQuery: anchor.title })}`);
    const board = page.getByRole('region', { name: '전체 프로젝트 보드', exact: true });
    const open = button(board, `${anchor.key} 업무 열기`);
    await expect(open).toBeVisible();
    await expect(button(board, `${predecessor.key} 업무 열기`)).toHaveCount(0);
    await expect(button(board, `${blocker.key} 업무 열기`)).toHaveCount(0);
    await open.click();
    await expect(page.getByRole('dialog', { name: anchor.title, exact: true })).toBeVisible();
    // The dialog's name follows the saved title, so it is found by its title field.
    const details = page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: '제목', exact: true }) });
    const review = page.getByRole('dialog', { name: '일정 변경 검토', exact: true });
    const confirm = button(review, '검토한 날짜로 저장');
    const title = `${anchor.title} 수정`;
    const comment = '검토하는 동안 작성 중인 댓글';
    const startDate = '2027-03-10';
    // The title saves on its own; only the date waits for the schedule review.
    await details.getByRole('textbox', { name: '제목', exact: true }).fill(title);
    await waitIssueSaved(details);
    const titled = (await live(anchor))!;
    expect(titled).toMatchObject({ title, startDate: anchor.startDate, version: anchor.version + 1 });
    await details.getByRole('textbox', { name: '댓글 내용', exact: true }).fill(comment);
    const startButton = await revealIssueProperty(details, '시작일');

    const firstResponse = responseAt(page, reviewPath(anchor), 'POST');
    await enterDate(page, details, '시작일', startDate);
    const first = await read<SchedulePreview>(await firstResponse);
    expect(first.changes).toMatchObject([{ id: anchor.id, fromStart: anchor.startDate, toStart: startDate }]);
    expect(first.warnings).toEqual(expect.arrayContaining([
      expect.stringContaining(`${predecessor.key} → ${anchor.key}`), expect.stringContaining(`${blocker.key} → ${anchor.key}`),
    ]));
    await expect(review).toBeVisible();
    await expect(review).toContainText(predecessor.title);
    await expect(review).toContainText(blocker.title);
    await expect(review).toContainText('2027-03-16');
    expect(await review.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    expect(await live(anchor)).toEqual(titled);
    await button(review, '날짜 다시 편집').click();
    await expect(review).toHaveCount(0);
    // Nothing was saved: the date shows the stored value and focus returns to the date that opened the review.
    await expect(startButton).toBeFocused();
    await expect(startButton).toHaveAccessibleName(`시작일: ${anchor.startDate}`);
    await expect(details.getByRole('textbox', { name: '제목', exact: true })).toHaveValue(title);
    await expect(details.getByRole('textbox', { name: '댓글 내용', exact: true })).toHaveValue(comment);

    // A failed check keeps my date on the row; retrying it opens the review, and 날짜 다시 편집 there
    // leaves no unsaved date behind.
    const patches: string[] = [];
    const countPatch = (sent: import('@playwright/test').Request) => {
      if (new URL(sent.url()).pathname === issuePath(anchor) && sent.method() === 'PATCH') patches.push(sent.url());
    };
    page.on('request', countPatch);
    await page.route(`**${reviewPath(anchor)}`, route => route.abort('failed'), { times: 1 });
    await enterDate(page, details, '시작일', startDate);
    const properties = await issueProperties(details);
    const failed = properties.getByRole('alert');
    await expect(failed).toBeVisible();
    await expect(startButton).toHaveAccessibleName(`시작일: ${startDate}`);
    const retriedResponse = responseAt(page, reviewPath(anchor), 'POST');
    await button(properties, '다시 시도').click();
    expect((await read<SchedulePreview>(await retriedResponse)).warnings.length).toBeGreaterThan(0);
    await expect(review).toBeVisible();
    await button(review, '날짜 다시 편집').click();
    await expect(review).toHaveCount(0);
    await expect(failed).toHaveCount(0);
    await expect(startButton).toHaveAccessibleName(`시작일: ${anchor.startDate}`);
    page.off('request', countPatch);
    expect(patches).toEqual([]);
    expect(await live(anchor)).toEqual(titled);

    const secondResponse = responseAt(page, reviewPath(anchor), 'POST');
    await enterDate(page, details, '시작일', startDate);
    const second = await read<SchedulePreview>(await secondResponse);
    await expect(review).toBeVisible();
    const changedBlocker = await read<Issue>(await request.patch(issuePath(blocker), { headers: { 'X-Actor-Id': peer.id }, data: {
      expectedVersion: blocker.version, endDate: '2027-03-17',
    } }));
    const rejectedResponse = responseAt(page, issuePath(anchor), 'PATCH');
    await confirm.click();
    const rejected = await rejectedResponse;
    expect(rejected.request().postDataJSON()).toMatchObject({ schedulePreviewId: second.previewId, startDate });
    await read(rejected, 409);
    expect(await live(anchor)).toEqual(titled);
    // The stale review is reported on the date row; trying again reviews the latest schedule.
    await issueProperties(details);
    const stale = properties.getByRole('alert').filter({ hasText: '일정 검토 이후 업무가 바뀌었습니다' });
    await expect(stale).toBeVisible();

    const freshResponse = responseAt(page, reviewPath(anchor), 'POST');
    await button(properties, '다시 시도').click();
    const fresh = await read<SchedulePreview>(await freshResponse);
    expect(fresh.previewId).not.toBe(second.previewId);
    await expect(review).toContainText('2027-03-18');
    const acceptedResponse = responseAt(page, issuePath(anchor), 'PATCH');
    await confirm.click();
    const accepted = await acceptedResponse;
    expect(accepted.request().postDataJSON()).toMatchObject({ schedulePreviewId: fresh.previewId, startDate });
    expect(await read<Issue>(accepted)).toMatchObject({ title, startDate, endDate: anchor.endDate, version: titled.version + 1 });
    await expect(review).toHaveCount(0);
    await expect(stale).toHaveCount(0);
    await expect(startButton).toHaveAccessibleName(`시작일: ${startDate}`);
    const updatedDetails = page.getByRole('dialog', { name: title, exact: true });
    await expect(updatedDetails.getByRole('textbox', { name: '댓글 내용', exact: true })).toHaveValue(comment);
    expect(await live(predecessor)).toEqual(predecessor);
    expect(await live(blocker)).toEqual(changedBlocker);
  } finally {
    for (const issue of created.reverse()) await removeIssue(request, issue);
    if (calendar) await request.patch(calendarPath, { data: { ...priorCalendar, expectedVersion: calendar.version } });
  }
});

test('일반 저장은 제목만 편집하면 바로 저장하고 날짜와 상태를 바꿀 때 자동 종료일을 함께 저장한다', async ({ page, request }) => {
  const { projects: [project] } = await workspace(request);
  const workflowPath = `/api/projects/${project.id}/workflow`;
  const original = await read<ProjectWorkflow>(await request.get(workflowPath));
  const calendar = await read<WorkCalendar>(await request.get(`/api/projects/${project.id}/calendar`));
  const days = 3;
  let workflow: ProjectWorkflow | undefined;
  let created: Issue | undefined;
  try {
    workflow = await read<ProjectWorkflow>(await request.patch(workflowPath, { data: {
      ...original, expectedVersion: original.version,
      statuses: original.statuses.map(status => ({ ...status, ...(status.id === 'in_progress' ? { defaultDueWorkdays: days } : {}) })),
    } }));
    const title = `날짜와 상태 함께 저장 ${randomUUID().slice(0, 8)}`;
    const changedTitle = `${title} 수정`;
    created = await read<Issue>(await request.post('/api/issues', { data: { projectId: project.id, title, status: 'todo' } }), 201);
    const sentReviews: unknown[] = [];
    const issue = created;
    page.on('request', sent => { if (new URL(sent.url()).pathname === reviewPath(issue)) sentReviews.push(sent.postDataJSON()); });
    await page.goto(`/#/${project.id}/issues?issue=${issue.id}`);
    const details = page.getByRole('dialog', { name: new RegExp(`^${title}`) });
    await details.getByRole('textbox', { name: '제목', exact: true }).fill(changedTitle);
    const renamedResponse = responseAt(page, issuePath(issue), 'PATCH');
    await details.getByRole('textbox', { name: '제목', exact: true }).press('Enter');
    const renamed = await renamedResponse;
    expect(renamed.request().postDataJSON()).not.toHaveProperty('schedulePreviewId');
    const renamedIssue = await read<Issue>(renamed);
    expect(sentReviews).toHaveLength(0);

    // Date and status are separate saves now: the date goes through the schedule review,
    // and the status change then fills in the automatic end date on the server. The start date is today (Seoul),
    // so the automatic end date, a few workdays after the change, never lands before it and is kept.
    const startDate = reservationLocalDateTime(new Date().toISOString()).slice(0, 10);
    // A schedule check that fails keeps showing the entered date with 다시 시도, instead of dropping it.
    await page.route(`**${reviewPath(issue)}`, route => route.abort('failed'), { times: 1 });
    await enterDate(page, details, '시작일', startDate);
    const properties = await issueProperties(details);
    await expect(properties.getByRole('alert')).toBeVisible();
    await expect(await revealIssueProperty(details, '시작일')).toHaveAccessibleName(`시작일: ${startDate}`);
    expect((await workspace(request)).issues.find(value => value.id === issue.id)?.startDate).toBeNull();
    const previewResponse = responseAt(page, reviewPath(issue), 'POST');
    const datedResponse = responseAt(page, issuePath(issue), 'PATCH');
    await button(properties, '다시 시도').click();
    const preview = await read<SchedulePreview>(await previewResponse);
    expect(preview.warnings).toEqual([]);
    expect(preview.changes).toMatchObject([{ id: issue.id, toStart: startDate }]);
    const dated = await datedResponse;
    expect(dated.request().postDataJSON()).toHaveProperty('schedulePreviewId', preview.previewId);
    expect(dated.request().postDataJSON()).not.toHaveProperty('endDate');
    const datedIssue = await read<Issue>(dated);
    expect(datedIssue).toMatchObject({ title: changedTitle, startDate, status: 'todo', version: renamedIssue.version + 1 });

    const savedResponse = responseAt(page, issuePath(issue), 'PATCH');
    await setIssueProperty(details, '상태', '진행 중');
    const saved = await savedResponse;
    expect(saved.request().postDataJSON()).not.toHaveProperty('endDate');
    const updated = await read<Issue>(saved);
    const expectedEnd = createCalendarMath(calendar).shift(reservationLocalDateTime(updated.updatedAt).slice(0, 10), days);
    expect(updated).toMatchObject({ title: changedTitle, startDate, status: 'in_progress', endDate: expectedEnd, version: datedIssue.version + 1 });
    await expect(await revealIssueProperty(details, '종료일')).toHaveAccessibleName(`종료일: ${expectedEnd}`);
    expect(sentReviews).toHaveLength(2);
    await expect(page.getByRole('dialog', { name: '일정 변경 검토', exact: true })).toHaveCount(0);
  } finally {
    if (created) await removeIssue(request, created);
    if (workflow) await request.patch(workflowPath, { data: { ...original, expectedVersion: workflow.version,
      statuses: original.statuses.map(status => ({ ...status, defaultDueWorkdays: status.defaultDueWorkdays ?? null })),
    } });
  }
});
