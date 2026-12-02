import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type APIResponse, type Locator, type Page } from '@playwright/test';
import type { Issue, SchedulePasteApplyResult, SchedulePastePreview, WorkspaceSnapshot } from '../../shared/types';
import { editIssueBody, issueProperties, issuePropertyButton, waitIssueSaved } from './issue-detail-helpers';

const original = { startDate: '2027-03-10', endDate: '2027-03-12', dueDate: '2027-03-15' };
const edited = { startDate: '2027-03-09', endDate: '2027-03-16', dueDate: original.dueDate };
const previewPath = '/api/schedule/row-edit/preview';
const applyPath = '/api/schedule/row-edit/apply';
const undoPath = '/api/schedule/undo';
const button = (within: Locator | Page, name: string) => within.getByRole('button', { name, exact: true });
const field = (within: Locator, name: string) => within.getByLabel(name, { exact: true });
const issuePath = (issue: Issue) => `/api/issues/${issue.id}`;

async function json<T>(response: Pick<APIResponse, 'status' | 'text' | 'json'>, expected = 200) {
  expect(response.status(), await response.text()).toBe(expected);
  return await response.json() as T;
}

const workspace = async (request: APIRequestContext) => json<WorkspaceSnapshot>(await request.get('/api/workspace'));
const waitPost = (page: Page, path: string) => page.waitForResponse(response =>
  new URL(response.url()).pathname === path && response.request().method() === 'POST');

async function createFixture(request: APIRequestContext) {
  const { projects: [project], users: [actor, peer] } = await workspace(request);
  const headers = { 'X-Actor-Id': actor.id };
  const suffix = randomUUID().slice(0, 8);
  const created: Issue[] = [];
  async function issue(title: string, dates: Partial<typeof original>) {
    const saved = await json<Issue>(await request.post('/api/issues', {
      headers, data: { title: `${title} ${suffix}`, projectId: project.id, ...dates },
    }), 201);
    created.push(saved);
    return saved;
  }
  return {
    project, actor, peer, issue,
    async close() {
      for (const saved of created.reverse()) {
        const removed = await request.delete(issuePath(saved), { headers });
        if (!removed.ok()) continue;
        const { trashEntryId } = await removed.json() as { trashEntryId: string };
        await request.delete(`/api/trash/${trashEntryId}`, { headers });
      }
    },
  };
}

async function openBoardTicket(page: Page, anchor: Issue, related: Issue, actorId: string) {
  await page.setViewportSize({ width: 360, height: 820 });
  await page.addInitScript(id => localStorage.setItem('donefac.actor', id), actorId);
  const query = new URLSearchParams({ boardQuery: anchor.title });
  await page.goto(`/#/${anchor.projectId}/teamboard?${query}`);
  const board = page.getByRole('region', { name: '전체 프로젝트 보드', exact: true });
  const opener = button(board, `${anchor.key} 업무 열기`);
  await expect(opener).toBeVisible({ timeout: 35_000 });
  await expect(button(board, `${related.key} 업무 열기`)).toHaveCount(0);
  await opener.click();
  await expect(page.getByRole('dialog', { name: anchor.title, exact: true })).toBeVisible();
  // The dialog's name follows the saved title, so it is found by its title field.
  const details = page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: '제목', exact: true }) });
  // At 360px the properties fold into chips; the schedule actions sit under the date rows.
  const properties = await issueProperties(details);
  const scheduleButton = button(properties, '일정과 연결 편집');
  const editor = page.getByRole('dialog', { name: '업무 일정과 연결 편집', exact: true });
  return { details, properties, scheduleButton, editor, location: page.url() };
}

/** The saved date a property row shows. */
async function expectDate(properties: Locator, name: string, value: string | null | undefined) {
  await expect(issuePropertyButton(properties, name)).toHaveAccessibleName(`${name}: ${value || '미정'}`);
}

async function choosePredecessor(editor: Locator, related: Issue) {
  const change = editor.getByRole('group', { name: '연결 변경 1', exact: true });
  await field(change, '선후행 연결 작업').selectOption('add');
  await field(change, '연결할 업무 검색').fill(related.key);
  await button(change, `${related.key} · ${related.title}`).click();
  await field(change, '연결 유형').selectOption('SS');
  await field(change, '간격 (근무일)').fill('1');
  return change;
}

function confirmNext(page: Page, accept: boolean) {
  return page.waitForEvent('dialog').then(async dialog => {
    const message = dialog.message();
    if (accept) await dialog.accept();
    else await dialog.dismiss();
    return message;
  });
}

async function readSchedule(request: APIRequestContext, anchor: Issue) {
  const { issues, dependencies } = await workspace(request);
  return {
    issue: issues.find(item => item.id === anchor.id),
    links: dependencies.filter(link => link.predecessorId === anchor.id || link.successorId === anchor.id),
  };
}

test('360px 보드 티켓에서 작성 중인 날짜와 선행 연결을 함께 저장하고 다른 초안을 보존한다', async ({ page, request }) => {
  test.setTimeout(80_000);
  const fixture = await createFixture(request);
  try {
    const anchor = await fixture.issue('검토할 업무 일정', original);
    const related = await fixture.issue('보드 조건에 가려진 선행 업무', { startDate: '2027-03-05', endDate: '2027-03-08' });
    const { details, properties, scheduleButton, editor, location } = await openBoardTicket(page, anchor, related, fixture.actor.id);
    const draftTitle = `${anchor.title} 초안`;
    const comment = '일정을 검토하는 동안 작성 중인 댓글';
    // The title saves on its own and dates are no longer drafted in the ticket: the dates are entered in the editor.
    await field(details, '제목').fill(draftTitle);
    await waitIssueSaved(details);
    const titled = (await readSchedule(request, anchor)).issue!;
    expect(titled).toMatchObject({ ...original, title: draftTitle, version: anchor.version + 1 });
    await field(details, '댓글 내용').fill(comment);
    await scheduleButton.click();
    await expect(editor).toBeVisible();
    await expect(field(editor, '시작일')).toHaveValue(original.startDate);
    await expect(field(editor, '종료일')).toHaveValue(original.endDate);
    await field(editor, '시작일').fill(edited.startDate);
    await field(editor, '종료일').fill(edited.endDate);
    const change = await choosePredecessor(editor, related);

    const keepDraft = confirmNext(page, false);
    await field(editor, '종료일').press('Escape');
    expect(await keepDraft).toContain('버리');
    await expect(editor).toBeVisible();
    await expect(field(editor, '시작일')).toHaveValue(edited.startDate);
    await expect(field(editor, '종료일')).toHaveValue(edited.endDate);
    await expect(change.getByText(`${related.key} · ${related.title}`, { exact: true })).toBeVisible();
    expect(page.url()).toBe(location);

    const discardEditor = confirmNext(page, true);
    await button(editor, '닫기').click();
    expect(await discardEditor).toContain('버리');
    await expect(editor).toHaveCount(0);
    await expect(scheduleButton).toBeFocused();
    await expectDate(properties, '시작일', original.startDate);
    await expectDate(properties, '종료일', original.endDate);
    await expect(field(details, '제목')).toHaveValue(draftTitle);
    await expect(field(details, '댓글 내용')).toHaveValue(comment);
    expect(await readSchedule(request, anchor)).toMatchObject({ issue: titled, links: [] });

    await scheduleButton.click();
    await expect(field(editor, '시작일')).toHaveValue(original.startDate);
    await field(editor, '시작일').fill(edited.startDate);
    await field(editor, '종료일').fill(edited.endDate);
    await choosePredecessor(editor, related);
    const preview = waitPost(page, previewPath);
    await button(editor, '변경 미리보기').click();
    expect(await json<SchedulePastePreview>(await preview)).toMatchObject({
      errors: [],
      changes: [{ id: anchor.id, fromStart: original.startDate, toStart: edited.startDate, fromEnd: original.endDate, toEnd: edited.endDate }],
      dependencyChanges: [{ predecessorKey: related.key, successorKey: anchor.key, before: null, after: { type: 'SS', lagDays: 1 } }],
    });
    expect(await readSchedule(request, anchor)).toMatchObject({ issue: titled, links: [] });

    const apply = waitPost(page, applyPath);
    await button(editor, '일정과 연결 적용').click();
    expect(await json<SchedulePasteApplyResult>(await apply)).toMatchObject({
      updated: [{ id: anchor.id, title: draftTitle, version: titled.version + 1, ...edited }],
      dependencyChanges: 1,
    });
    await expect(editor).toHaveCount(0);
    await expect(scheduleButton).toBeFocused();
    expect(page.url()).toBe(location);
    await expectDate(properties, '시작일', edited.startDate);
    await expectDate(properties, '종료일', edited.endDate);
    await expect(field(details, '제목')).toHaveValue(draftTitle);
    await expect(field(details, '댓글 내용')).toHaveValue(comment);
    const dependencies = details.getByRole('region', { name: '업무 의존성', exact: true });
    await expect(dependencies.locator(`[data-related-schedule-issue="${related.id}"]`)).toContainText('선행');
    expect(await readSchedule(request, anchor)).toMatchObject({
      issue: { ...edited, title: draftTitle, version: titled.version + 1 },
      links: [{ predecessorId: related.id, successorId: anchor.id, type: 'SS', lagDays: 1 }],
    });
  } finally {
    await fixture.close();
  }
});

test('티켓 상세 일정 미리보기 뒤 다른 작성자가 저장하면 날짜와 연결이 함께 보류된다', async ({ page, request }) => {
  test.setTimeout(80_000);
  const fixture = await createFixture(request);
  try {
    const anchor = await fixture.issue('동시 일정 변경 기준 업무', original);
    const related = await fixture.issue('동시 일정 변경 선행 업무', { startDate: '2027-03-05', endDate: '2027-03-08' });
    const { details, properties, scheduleButton, editor, location } = await openBoardTicket(page, anchor, related, fixture.actor.id);
    await field(details, '댓글 내용').fill('동시 저장을 검토하는 동안 작성 중');
    await scheduleButton.click();
    await field(editor, '시작일').fill(edited.startDate);
    await field(editor, '종료일').fill(edited.endDate);
    const change = await choosePredecessor(editor, related);
    await button(editor, '변경 미리보기').click();
    await expect(button(editor, '일정과 연결 적용')).toBeEnabled();

    const remote = await json<Issue>(await request.patch(issuePath(anchor), {
      headers: { 'X-Actor-Id': fixture.peer.id },
      data: { expectedVersion: anchor.version, description: '다른 작업자가 먼저 저장한 설명' },
    }));
    const rejected = waitPost(page, applyPath);
    await button(editor, '일정과 연결 적용').click();
    expect((await rejected).status()).toBe(409);
    await expect(editor.getByRole('alert')).toContainText('날짜와 연결 입력을 유지했습니다');
    await expect(field(editor, '시작일')).toHaveValue(edited.startDate);
    await expect(field(editor, '종료일')).toHaveValue(edited.endDate);
    await expect(change.getByText(`${related.key} · ${related.title}`, { exact: true })).toBeVisible();
    await expect(button(editor, '일정과 연결 적용')).toBeDisabled();
    expect(await readSchedule(request, anchor)).toMatchObject({
      issue: { ...original, description: remote.description, version: remote.version },
      links: [],
    });

    const stay = confirmNext(page, false);
    await page.goBack();
    expect(await stay).toContain('버리');
    await expect.poll(() => page.url()).toBe(location);
    await expect(editor).toBeVisible();
    await expect(field(editor, '종료일')).toHaveValue(edited.endDate);

    const discardEditor = confirmNext(page, true);
    await button(editor, '닫기').click();
    expect(await discardEditor).toContain('버리');
    await expect(editor).toHaveCount(0);
    await expect(scheduleButton).toBeFocused();
    await expectDate(properties, '시작일', original.startDate);
    await expectDate(properties, '종료일', original.endDate);
    await expect(field(details, '댓글 내용')).toHaveValue('동시 저장을 검토하는 동안 작성 중');
  } finally {
    await fixture.close();
  }
});

test('댓글 저장으로 갱신된 티켓에서 동료 날짜와 날짜 초안을 비교한 뒤 남은 제목을 저장한다', async ({ page, request }) => {
  test.setTimeout(80_000);
  const fixture = await createFixture(request);
  try {
    const anchor = await fixture.issue('갱신된 작업일과 날짜 초안을 비교할 업무', original);
    const related = await fixture.issue('보드에서 숨긴 다른 업무', {});
    const { details, properties, scheduleButton, location } = await openBoardTicket(page, anchor, related, fixture.actor.id);
    const draftTitle = `${anchor.title} 제목 초안`;
    const draftComment = '일정 검토 중에 이어서 작성할 댓글';
    // The title saves on its own before the colleague's change.
    await field(details, '제목').fill(draftTitle);
    await waitIssueSaved(details);
    const titled = (await readSchedule(request, anchor)).issue!;
    expect(titled).toMatchObject({ title: draftTitle, version: anchor.version + 1 });
    await field(details, '댓글 내용').fill(draftComment);

    const remote = await json<Issue>(await request.patch(issuePath(anchor), {
      headers: { 'X-Actor-Id': fixture.peer.id },
      data: { expectedVersion: titled.version, startDate: '2027-03-11', endDate: '2027-03-15', description: '동료가 먼저 저장한 설명' },
    }));
    // Dates are no longer drafted in the ticket: a start date entered over the colleague's unseen change is
    // reviewed against the version this ticket saw, rejected, and the latest dates are loaded for comparison.
    await expectDate(properties, '시작일', original.startDate);
    const sentReviews: Record<string, unknown>[] = [];
    page.on('request', sent => { if (new URL(sent.url()).pathname === `${issuePath(anchor)}/schedule-save-preview`) sentReviews.push(sent.postDataJSON()); });
    await issuePropertyButton(properties, '시작일').click();
    const picker = page.getByRole('dialog', { name: '시작일 선택', exact: true });
    await picker.getByLabel('시작일', { exact: true }).fill(edited.startDate);
    await button(picker, '적용').click();
    const failure = properties.getByRole('alert').filter({ hasText: '다른 사람이 먼저 업무를 바꿨습니다' });
    await expect(failure).toBeVisible();
    expect(sentReviews).toMatchObject([{ expectedVersion: titled.version, startDate: edited.startDate, endDate: original.endDate }]);
    // The row keeps the date I entered while the failure is shown; the rest follows the loaded copy.
    await expectDate(properties, '시작일', edited.startDate);
    await expectDate(properties, '종료일', remote.endDate);
    await expect(details.getByRole('textbox', { name: '본문', exact: true })).toHaveText(remote.description);
    expect((await readSchedule(request, anchor)).issue).toEqual(remote);

    // 되돌리기 drops my date and shows the colleague's; nothing is sent.
    const patches: string[] = [];
    page.on('request', sent => { if (new URL(sent.url()).pathname === issuePath(anchor) && sent.method() === 'PATCH') patches.push(sent.url()); });
    await button(properties, '되돌리기').click();
    await expect(failure).toHaveCount(0);
    await expectDate(properties, '시작일', remote.startDate);
    await expectDate(properties, '종료일', remote.endDate);
    expect(patches).toEqual([]);
    expect(sentReviews).toHaveLength(1);

    // Another unseen change, and my date again: this time 다시 시도 reviews it against the latest copy.
    const latest = await json<Issue>(await request.patch(issuePath(anchor), {
      headers: { 'X-Actor-Id': fixture.peer.id },
      data: { expectedVersion: remote.version, description: '동료가 다시 고친 설명' },
    }));
    await issuePropertyButton(properties, '시작일').click();
    await picker.getByLabel('시작일', { exact: true }).fill(edited.startDate);
    await button(picker, '적용').click();
    await expect(failure).toBeVisible();
    expect(sentReviews[1]).toMatchObject({ expectedVersion: remote.version, startDate: edited.startDate, endDate: remote.endDate });
    await expectDate(properties, '시작일', edited.startDate);
    await expect(details.getByRole('textbox', { name: '본문', exact: true })).toHaveText(latest.description);
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === issuePath(anchor) && response.request().method() === 'PATCH');
    await button(properties, '다시 시도').click();
    const saveResponse = await saved;
    expect(saveResponse.request().postDataJSON()).toMatchObject({ expectedVersion: latest.version, startDate: edited.startDate, schedulePreviewId: expect.any(String) });
    expect(sentReviews[2]).toMatchObject({ expectedVersion: latest.version, startDate: edited.startDate, endDate: remote.endDate });
    const result = await json<Issue>(saveResponse);
    expect(result).toMatchObject({ id: anchor.id, version: latest.version + 1, title: draftTitle, description: latest.description,
      startDate: edited.startDate, endDate: remote.endDate, dueDate: original.dueDate });
    await expect(failure).toHaveCount(0);
    await expectDate(properties, '시작일', edited.startDate);
    await expectDate(properties, '종료일', remote.endDate);
    await expect(field(details, '제목')).toHaveValue(draftTitle);
    await expect(field(details, '댓글 내용')).toHaveValue(draftComment);
    await expect(scheduleButton).toBeVisible();
    expect(await readSchedule(request, anchor)).toEqual({ issue: result, links: [] });
    expect(page.url()).toBe(location);
  } finally {
    await fixture.close();
  }
});

test('동료 날짜를 유지하고 선후행 연결만 저장한 뒤 남은 티켓 초안을 저장한다', async ({ page, request }) => {
  test.setTimeout(80_000);
  const fixture = await createFixture(request);
  try {
    const anchor = await fixture.issue('동료 일정 위에 선행만 연결할 업무', original);
    const related = await fixture.issue('새로 연결할 선행 업무', { startDate: '2027-03-05', endDate: '2027-03-08' });
    const { details, properties, scheduleButton, editor } = await openBoardTicket(page, anchor, related, fixture.actor.id);
    const draftTitle = `${anchor.title} 제목 초안`;
    const peerDates = { startDate: '2027-03-11', endDate: '2027-03-15', dueDate: '2027-03-19' };
    // The title saves on its own; there is no ticket date draft to carry into the editor any more.
    await field(details, '제목').fill(draftTitle);
    await waitIssueSaved(details);
    const titled = (await readSchedule(request, anchor)).issue!;
    const remote = await json<Issue>(await request.patch(issuePath(anchor), {
      headers: { 'X-Actor-Id': fixture.peer.id }, data: { expectedVersion: titled.version, ...peerDates },
    }));
    await field(details, '댓글 내용').fill('선행을 연결하기 전에 동료 일정을 다시 불러오는 댓글');
    await button(details, '댓글 등록').click();
    await expect(details.getByText('선행을 연결하기 전에 동료 일정을 다시 불러오는 댓글', { exact: true })).toBeVisible();
    // The refresh shows the colleague's dates; nothing conflicts because no date was drafted.
    await expectDate(properties, '시작일', peerDates.startDate);
    await expectDate(properties, '목표 마감일', peerDates.dueDate);
    await expect(details.getByRole('alert').filter({ hasText: '다른 사람의 변경사항이 있습니다' })).toHaveCount(0);

    await scheduleButton.click();
    await expect(field(editor, '시작일')).toHaveValue(peerDates.startDate);
    await expect(button(editor, '시작일 저장값 사용')).toHaveCount(0);
    await choosePredecessor(editor, related);
    const [previewResponse] = await Promise.all([waitPost(page, previewPath), button(editor, '변경 미리보기').click()]);
    expect(previewResponse.request().postDataJSON()).toEqual({ projectId: anchor.projectId,
      issue: { id: anchor.id, expectedVersion: remote.version }, changes: {}, dependency: {
        action: 'add', direction: 'predecessor', relatedIssue: { id: related.id, expectedVersion: related.version }, type: 'SS', lagDays: 1,
      },
    });
    const preview = await json<SchedulePastePreview>(previewResponse);
    expect(preview).toMatchObject({ errors: [], changes: [], dependencyChanges: [{
      predecessorKey: related.key, successorKey: anchor.key, before: null, after: { type: 'SS', lagDays: 1 },
    }] });
    expect(await readSchedule(request, anchor)).toEqual({ issue: remote, links: [] });

    const [applyResponse] = await Promise.all([waitPost(page, applyPath), button(editor, '일정과 연결 적용').click()]);
    expect(applyResponse.request().postDataJSON()).toEqual({ previewId: preview.previewId });
    expect(await json<SchedulePasteApplyResult>(applyResponse)).toMatchObject({ updated: [], dependencyChanges: 1 });
    await expect(editor).toHaveCount(0);
    await expect(scheduleButton).toBeFocused();
    await expect(field(details, '제목')).toHaveValue(draftTitle);
    await expectDate(properties, '시작일', peerDates.startDate);
    await expectDate(properties, '종료일', peerDates.endDate);
    await expectDate(properties, '목표 마감일', peerDates.dueDate);
    const { issue: afterLinks, links } = await readSchedule(request, anchor);
    expect(afterLinks).toEqual(remote);
    expect(afterLinks).toMatchObject({ title: draftTitle, ...peerDates });
    expect(links).toMatchObject([{ predecessorId: related.id, successorId: anchor.id, type: 'SS', lagDays: 1 }]);
  } finally {
    await fixture.close();
  }
});

test('일정을 따로 저장해도 동료와 함께 바꾼 설명은 상세의 충돌 상태로 남는다', async ({ page, request }) => {
  test.setTimeout(80_000);
  const fixture = await createFixture(request);
  try {
    const anchor = await fixture.issue('설명 충돌과 별도로 일정을 저장할 업무', original);
    const related = await fixture.issue('보드에서 숨긴 다른 업무', {});
    const { details, properties, scheduleButton, editor } = await openBoardTicket(page, anchor, related, fixture.actor.id);
    const draftDescription = '다른 작업을 끝낸 뒤 다시 검토할 설명 초안';
    const remote = await json<Issue>(await request.patch(issuePath(anchor), {
      headers: { 'X-Actor-Id': fixture.peer.id },
      data: { expectedVersion: anchor.version, description: '동료와 겹치는 서버 설명' },
    }));
    // My body autosaves against the version I opened, meets the colleague's description and stops with the banner.
    const rejected = page.waitForResponse(response => new URL(response.url()).pathname === issuePath(anchor) && response.request().method() === 'PATCH');
    await editIssueBody(details, draftDescription);
    expect((await rejected).request().postDataJSON()).toMatchObject({ expectedVersion: anchor.version, description: draftDescription });
    const conflict = details.getByRole('alert').filter({ hasText: '다른 사람의 변경사항이 있습니다' });
    await expect(conflict).toBeVisible();

    await scheduleButton.click();
    await field(editor, '시작일').fill(edited.startDate);
    await button(editor, '변경 미리보기').click();
    const apply = button(editor, '일정과 연결 적용');
    await expect(apply).toBeEnabled();
    const [response] = await Promise.all([waitPost(page, applyPath), apply.click()]);
    const result = await json<SchedulePasteApplyResult>(response);
    expect(result.updated).toMatchObject([{ id: anchor.id, version: remote.version + 1,
      description: remote.description, startDate: edited.startDate, endDate: original.endDate }]);
    await expect(editor).toHaveCount(0);
    await expect(conflict).toBeVisible();
    await expect(details.getByRole('textbox', { name: '본문', exact: true })).toHaveText(draftDescription);
    await expectDate(properties, '시작일', edited.startDate);
    await expect(button(properties, '일정과 연결 되돌리기')).toBeVisible();
    expect(await readSchedule(request, anchor)).toEqual({ issue: result.updated[0], links: [] });

    // While the banner is up nothing is sent over the colleague's description.
    const later: string[] = [];
    page.on('request', sent => { if (new URL(sent.url()).pathname === issuePath(anchor) && sent.method() === 'PATCH') later.push(sent.url()); });
    await page.waitForTimeout(1_500);
    expect(later).toEqual([]);
    await expect(conflict).toBeVisible();
    await expect(details.getByRole('textbox', { name: '본문', exact: true })).toHaveText(draftDescription);
    expect(await readSchedule(request, anchor)).toEqual({ issue: result.updated[0], links: [] });
  } finally {
    await fixture.close();
  }
});

test('티켓을 다시 연 뒤 응답이 끊겨도 일정과 연결을 한 번만 되돌리고 초안을 보존한다', async ({ page, request }) => {
  test.setTimeout(80_000);
  const fixture = await createFixture(request);
  try {
    const anchor = await fixture.issue('되돌릴 일정 기준 업무', original);
    const related = await fixture.issue('되돌릴 선행 연결 업무', { startDate: '2027-03-05', endDate: '2027-03-08' });
    const { details, properties, scheduleButton, editor, location } = await openBoardTicket(page, anchor, related, fixture.actor.id);
    await scheduleButton.click();
    await field(editor, '시작일').fill(edited.startDate);
    await field(editor, '종료일').fill(edited.endDate);
    await choosePredecessor(editor, related);
    await button(editor, '변경 미리보기').click();
    const applied = waitPost(page, applyPath);
    await button(editor, '일정과 연결 적용').click();
    const receipt = await json<SchedulePasteApplyResult>(await applied);
    await expect(editor).toHaveCount(0);
    await expectDate(properties, '시작일', edited.startDate);
    await expectDate(properties, '종료일', edited.endDate);
    const dependencies = details.getByRole('region', { name: '업무 의존성', exact: true });
    const predecessor = dependencies.locator(`[data-related-schedule-issue="${related.id}"]`);
    await expect(predecessor).toBeVisible();

    await button(details, '업무 상세 닫기').click();
    await expect(details).toHaveCount(0);
    await page.reload();
    const reopen = button(page.getByRole('region', { name: '전체 프로젝트 보드', exact: true }), `${anchor.key} 업무 열기`);
    const lookup = page.waitForResponse(value => {
      const url = new URL(value.url());
      return url.pathname === `${undoPath}/latest` && url.searchParams.get('scope') === 'issue' && url.searchParams.get('id') === anchor.id;
    });
    await reopen.click();
    expect(await json(await lookup)).toMatchObject({ undo: { undoId: receipt.undoId, issueCount: 1, dependencyChanges: 1 } });
    await issueProperties(details);

    // Title and dates save at once now, and any saved change makes the schedule undo unavailable (its version
    // check), so the draft kept across the undo is the unsent comment.
    const draftComment = '일정을 되돌리기 전에 작성 중인 댓글';
    await field(details, '댓글 내용').fill(draftComment);
    const undoButton = button(properties, '일정과 연결 되돌리기');
    const undoAttempts: { retry: string | null; body: unknown }[] = [];
    await page.route(url => url.pathname === undoPath, async route => {
      undoAttempts.push({ retry: new URL(route.request().url()).searchParams.get('retry'), body: route.request().postDataJSON() });
      if (undoAttempts.length > 1) return route.continue();
      const saved = await route.fetch();
      expect(saved.status()).toBe(200);
      await route.abort('failed');
    });
    const undone = page.waitForResponse(value => {
      const url = new URL(value.url());
      return url.pathname === undoPath && url.searchParams.get('retry') === 'true' && value.request().method() === 'POST';
    });
    await undoButton.click();
    const response = await undone;
    expect(response.request().postDataJSON()).toEqual({ undoId: receipt.undoId });
    expect(await json<Omit<SchedulePasteApplyResult, 'undoId'>>(response)).toMatchObject({
      updated: [{ ...original, id: anchor.id, title: anchor.title, version: anchor.version + 2 }],
      dependencyChanges: 1, duplicate: true,
    });
    expect(undoAttempts).toEqual([{ retry: null, body: { undoId: receipt.undoId } }, { retry: 'true', body: { undoId: receipt.undoId } }]);
    await expect(undoButton).toHaveCount(0);
    await expect(scheduleButton).toBeFocused();
    await expect(predecessor).toHaveCount(0);
    await expectDate(properties, '시작일', original.startDate);
    await expectDate(properties, '종료일', original.endDate);
    await expectDate(properties, '목표 마감일', original.dueDate);
    await expect(field(details, '제목')).toHaveValue(anchor.title);
    await expect(field(details, '댓글 내용')).toHaveValue(draftComment);
    await expect(details.getByRole('alert').filter({ hasText: '다른 사람의 변경사항이 있습니다' })).toHaveCount(0);
    expect(page.url()).toBe(location);
    expect(await readSchedule(request, anchor)).toMatchObject({
      issue: { ...original, title: anchor.title, version: anchor.version + 2 },
      links: [],
    });
  } finally {
    await fixture.close();
  }
});
