import { test, expect, type APIRequestContext, type Locator } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Issue, PlanningItem, PlanningKind, WorkspaceSnapshot } from '../../shared/types';
import { editIssueBody, issueDialog, revealIssueProperty, waitIssueSaved } from './issue-detail-helpers';

const labels = { cycle: '스프린트', module: '모듈', release: '릴리스' };
const dateAt = (offset: number) => { const date = new Date(); date.setUTCDate(date.getUTCDate() + offset); return date.toISOString().slice(0, 10); };
const snapshot = async (request: APIRequestContext) => await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
async function plan(request: APIRequestContext, projectId: string, kind: PlanningKind, name: string) { const response = await request.post('/api/planning-items', { data: { projectId, kind, name } }); expect(response.ok()).toBeTruthy(); return await response.json() as PlanningItem; }
/** Opens the plan property's picker in the issue detail and returns its select. */
async function openPlanPicker(panel: Locator, name: string) {
  await (await revealIssueProperty(panel, name)).click();
  const picker = panel.page().getByRole('dialog', { name: `${name} 선택`, exact: true });
  await expect(picker).toBeVisible();
  return picker.getByRole('combobox');
}
async function cleanPlan(request: APIRequestContext, id: string) { const response = await request.get(`/api/planning-items/${id}`); if (!response.ok()) return; const item = await response.json() as PlanningItem; await request.delete(`/api/planning-items/${id}?expectedVersion=${item.version}`); }

test('360px에서 선택한 릴리스를 다시 열고 간트에서 연결 업무의 비어 있는 종료일을 저장한다', async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 360, height: 820 });
  const { projects: [project] } = await snapshot(request);
  const suffix = randomUUID().slice(0, 8);
  const created: PlanningItem[] = [];
  const issues: Issue[] = [];
  const startDate = dateAt(1), endDate = dateAt(4), targetDate = dateAt(6);
  async function release(name: string) {
    const response = await request.post('/api/planning-items', { data: {
      projectId: project.id, kind: 'release', name: `${name} ${suffix}`, startDate, endDate: targetDate, targetDate,
    } });
    expect(response.status(), await response.text()).toBe(201);
    const result = await response.json() as PlanningItem;
    created.push(result);
    return result;
  }
  async function issue(title: string, releaseId: string, finish: string | null) {
    const response = await request.post('/api/issues', { data: {
      projectId: project.id, title: `${title} ${suffix}`, releaseId, startDate, endDate: finish,
    } });
    expect(response.status(), await response.text()).toBe(201);
    const result = await response.json() as Issue;
    issues.push(result);
    return result;
  }

  try {
    const other = await release('A 먼저 보이는 릴리스');
    const selected = await release('Z 직접 선택한 릴리스');
    const missing = await issue('종료일이 비어 있는 연결 업무', selected.id, null);
    const outOfPlan = await issue('다른 릴리스에 연결된 업무', other.id, endDate);
    const planPath = `#/${project.id}/planning`;
    const selectedPath = `${planPath}/${selected.id}`;
    const ganttPath = `#/${project.id}/gantt/${selected.id}`;
    const chart = page.getByRole('region', { name: '간트 차트', exact: true });
    const chartRow = (id: string) => chart.locator(`[data-issue-id="${id}"]`);
    const editor = page.getByRole('region', { name: '릴리스 상세', exact: true });
    const name = editor.getByLabel('계획 이름', { exact: true });
    const linked = editor.locator('.planning-membership-row').filter({ hasText: missing.title });
    const onlyLinked = page.getByRole('checkbox', { name: '연결된 업무만', exact: true });

    await page.goto(`/${planPath}`);
    await page.locator('.planning-kind-tabs').getByRole('button', { name: /^릴리스/ }).click();
    await expect(name).toBeVisible();
    await expect(name).not.toHaveValue(selected.name);
    await page.locator('.planning-item-card').filter({ hasText: selected.name }).click();

    async function expectSelectedPlan() {
      await expect(page).toHaveURL(url => url.hash === selectedPath);
      await expect(name).toHaveValue(selected.name);
      await expect(linked.getByRole('checkbox', { name: `${missing.key} 계획 연결`, exact: true })).toBeChecked();
      await expect(linked.locator(`time[datetime="${startDate}"]`)).toBeVisible();
      await expect(editor.getByText(outOfPlan.title, { exact: true })).toHaveCount(0);
    }
    await expectSelectedPlan();
    await expect(linked.getByText('종료일 미정', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: '간트에서 열기', exact: true }).click();
    await expect(page).toHaveURL(url => url.hash === ganttPath);
    await expect(onlyLinked).not.toBeChecked();
    await expect(chartRow(outOfPlan.id)).toBeVisible();
    await page.goBack();
    await expectSelectedPlan();

    await page.getByRole('link', { name: '릴리스 준비 점검', exact: true }).click();
    await expect(page).toHaveURL(url => url.hash === `#/${project.id}/reports/blockers?release=${selected.id}`);
    const report = page.getByRole('tabpanel', { name: '진행 차단', exact: true });
    await expect(report.getByRole('region', { name: '릴리스 범위', exact: true })).toContainText(selected.name);
    await expect(report.getByRole('article', { name: `준비 확인 업무 ${missing.key}`, exact: true })).toContainText('종료일 미정');
    await page.goBack();
    await expectSelectedPlan();

    await linked.getByRole('button', { name: `${missing.key} 간트에서 날짜 입력`, exact: true }).click();
    await expect(page).toHaveURL(url => {
      const [path, query] = url.hash.split('?');
      const params = new URLSearchParams(query);
      return path === ganttPath && params.get('focusIssue') === missing.id && params.get('focusDate') === 'endDate';
    });
    await expect(onlyLinked).toBeChecked();
    await expect(chartRow(outOfPlan.id)).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: '간트 업무 검색', exact: true })).toHaveValue('');
    const end = chartRow(missing.id).getByLabel(`${missing.key} 종료일`, { exact: true });
    await expect(end).toBeFocused();
    await expect(end).toHaveValue('');
    const preview = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/schedule/manual-preview');
    const apply = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/schedule/manual-apply');
    await end.fill(endDate);
    await end.press('Enter');
    expect((await preview).request().postDataJSON()).toEqual({ changes: [{ id: missing.id, expectedVersion: missing.version, startDate, endDate }] });
    const saved = await apply;
    expect(saved.ok(), await saved.text()).toBe(true);
    expect(await saved.json()).toMatchObject({ updated: [{ id: missing.id, releaseId: selected.id, startDate, endDate }] });
    await expect(chartRow(missing.id).getByRole('button', { name: `${missing.key} 날짜 저장`, exact: true })).toHaveCount(0);
    await page.goBack();
    await expectSelectedPlan();
    await expect(linked.locator(`time[datetime="${endDate}"]`)).toBeVisible();
    await expect(linked.getByText('종료일 미정', { exact: true })).toHaveCount(0);
    await linked.getByRole('button', { name: `${missing.key} 간트에서 일정 보기`, exact: true }).click();
    await expect(page).toHaveURL(url => {
      const [path, query] = url.hash.split('?');
      const params = new URLSearchParams(query);
      return path === ganttPath && params.get('focusIssue') === missing.id && !params.has('focusDate');
    });
    await expect(onlyLinked).toBeChecked();
    await expect(chartRow(missing.id)).toHaveAttribute('data-focused-issue', 'true');
    await expect(chartRow(outOfPlan.id)).toHaveCount(0);
    await page.goBack();
    await expectSelectedPlan();
    await expect(linked.locator(`time[datetime="${endDate}"]`)).toBeVisible();
  } finally {
    for (const item of issues.reverse()) {
      const response = await request.delete(`/api/issues/${item.id}`);
      if (response.ok()) await request.delete(`/api/trash/${(await response.json() as { trashEntryId: string }).trashEntryId}`);
    }
    for (const item of created.reverse()) await cleanPlan(request, item.id);
  }
});

test('스프린트·모듈·릴리스를 생성하고 책임자와 날짜 및 상태를 저장한다', async ({ page, request }) => {
  const initial = await snapshot(request), project = initial.projects[0];
  const created: PlanningItem[] = [];
  try {
    await page.goto(`/#/${project.id}/planning`);
    await expect(page.getByRole('heading', { name: '스프린트 · 모듈 · 릴리스', exact: true })).toBeVisible();
    for (const kind of ['cycle', 'module', 'release'] as const) {
      await page.locator('.planning-kind-tabs button').filter({ hasText: labels[kind] }).click();
      await page.getByRole('button', { name: `${labels[kind]} 만들기`, exact: true }).first().click();
      const editor = page.getByRole('region', { name: `${labels[kind]} 상세` });
      const name = `${labels[kind]} 브라우저 검사 ${Date.now()}`;
      await editor.getByLabel('계획 이름', { exact: true }).fill(name);
      await editor.getByLabel('계획 설명', { exact: true }).fill('팀 목표와 범위를 검증하는 합성 계획');
      await editor.getByLabel('계획 상태', { exact: true }).selectOption('active');
      await editor.getByLabel('계획 책임자', { exact: true }).selectOption(initial.users[0].id);
      await editor.getByLabel('계획 시작일', { exact: true }).fill(dateAt(0));
      await editor.getByLabel('계획 종료일', { exact: true }).fill(dateAt(7));
      await editor.getByLabel('계획 목표일', { exact: true }).fill(dateAt(9));
      const response = page.waitForResponse(value => value.url().endsWith('/api/planning-items') && value.request().method() === 'POST');
      await editor.getByRole('button', { name: '계획 만들기', exact: true }).click();
      const item = await (await response).json() as PlanningItem; created.push(item);
      expect({ kind: item.kind, owner: item.ownerId, status: item.status, end: item.endDate }).toEqual({ kind, owner: initial.users[0].id, status: 'active', end: dateAt(7) });
      await expect(editor.getByLabel('계획 이름', { exact: true })).toBeEnabled();
      await editor.getByLabel('계획 이름', { exact: true }).fill(`${name} 수정`);
      await editor.getByRole('button', { name: '계획 저장', exact: true }).click();
      await expect.poll(async () => (await snapshot(request)).planningItems?.find(value => value.id === item.id)?.name).toBe(`${name} 수정`);
      await expect(editor.getByLabel('계획 이름', { exact: true })).toBeEnabled();
      await expect(editor.getByRole('button', { name: '계획 저장', exact: true })).toBeDisabled();
    }
  } finally { for (const item of created) await cleanPlan(request, item.id); }
});

test('업무 일괄 배정의 충돌은 전체 취소되고 선택은 유지되며 보관된 현재 연결도 보존된다', async ({ page, request }) => {
  const initial = await snapshot(request), project = initial.projects[0];
  const item = await plan(request, project.id, 'cycle', `배정 검사 ${Date.now()}`);
  const issues: Issue[] = [];
  const prefix = `계획 배정 업무 ${Date.now()}`;
  try {
    for (let index = 0; index < 2; index++) { const response = await request.post('/api/issues', { data: { projectId: project.id, title: `${prefix}-${index}` } }); expect(response.ok()).toBeTruthy(); issues.push(await response.json() as Issue); }
    await page.goto(`/#/${project.id}/planning`);
    await page.locator('.planning-item-card').filter({ hasText: item.name }).click();
    const editor = page.getByRole('region', { name: '스프린트 상세' });
    await editor.getByRole('button', { name: '업무 연결·해제', exact: true }).click();
    await editor.getByLabel('연결할 업무 검색', { exact: true }).fill(prefix);
    for (const issue of issues) await editor.getByRole('checkbox', { name: `${issue.key} 계획 연결`, exact: true }).check();
    expect((await request.patch(`/api/issues/${issues[1].id}`, { data: { expectedVersion: issues[1].version, description: '다른 작업자의 변경' } })).ok()).toBeTruthy();
    const conflictResponse = page.waitForResponse(value => value.url().endsWith(`/planning-items/${item.id}/issues`) && value.request().method() === 'POST');
    await editor.getByRole('button', { name: '연결 변경 적용', exact: true }).click();
    expect((await conflictResponse).status()).toBe(409);
    await expect(editor.getByRole('alert')).toContainText('선택한 변경은 유지됩니다');
    const unchanged = await snapshot(request); for (const issue of issues) expect(unchanged.issues.find(value => value.id === issue.id)?.cycleId ?? null).toBeNull();
    for (const issue of issues) await expect(editor.getByRole('checkbox', { name: `${issue.key} 계획 연결`, exact: true })).toBeChecked();
    await editor.getByRole('button', { name: '선택 초기화', exact: true }).click();
    for (const issue of issues) await editor.getByRole('checkbox', { name: `${issue.key} 계획 연결`, exact: true }).check();
    await editor.getByRole('button', { name: '연결 변경 적용', exact: true }).click();
    await expect.poll(async () => (await snapshot(request)).issues.filter(value => issues.some(issue => issue.id === value.id) && value.cycleId === item.id).length).toBe(2);
    await expect(editor.getByRole('button', { name: '계획 삭제', exact: true })).toBeDisabled();
    let latest = await snapshot(request);
    for (let index = 0; index < issues.length; index++) { const current = latest.issues.find(value => value.id === issues[index].id)!; expect((await request.patch(`/api/issues/${current.id}`, { data: { expectedVersion: current.version, status: index === 0 ? 'done' : 'cancelled' } })).ok()).toBeTruthy(); }
    await page.reload(); await page.locator('.planning-item-card').filter({ hasText: item.name }).click();
    await expect(editor.locator('.planning-issue-summary strong')).toHaveText('100%');
    mkdirSync('docs/screenshots', { recursive: true });
    await page.screenshot({ path: 'docs/screenshots/planning.png', fullPage: true });
    await editor.getByRole('checkbox', { name: `${issues[0].key} 계획 연결`, exact: true }).uncheck();
    await editor.getByRole('button', { name: '연결 변경 적용', exact: true }).click();
    await expect.poll(async () => (await snapshot(request)).issues.find(value => value.id === issues[0].id)?.cycleId ?? null).toBeNull();
    await editor.getByRole('button', { name: '보관 상태로 변경', exact: true }).click();
    await editor.getByRole('button', { name: '계획 저장', exact: true }).click();
    await expect.poll(async () => (await snapshot(request)).planningItems?.find(value => value.id === item.id)?.status).toBe('archived');
    await expect(editor.getByLabel('계획 상태', { exact: true })).toBeEnabled();
    await expect(editor.getByLabel('계획 상태', { exact: true })).toHaveValue('archived');
    await editor.locator('.planning-linked-issue').filter({ hasText: issues[1].title }).click();
    const panel = issueDialog(page);
    const cycleSelect = await openPlanPicker(panel, '스프린트');
    await expect(cycleSelect).toHaveValue(item.id);
    await expect(cycleSelect.locator('option:checked')).toContainText('보관됨');
    await page.keyboard.press('Escape');
    await expect(cycleSelect).toHaveCount(0);
    // The body autosaves on its own; the save sends only the body, so the archived cycle link stays.
    const saved = page.waitForResponse(value => value.url().endsWith(`/api/issues/${issues[1].id}`) && value.request().method() === 'PATCH');
    await editIssueBody(panel, '보관된 현재 연결은 유지합니다');
    const savedResponse = await saved;
    expect(savedResponse.status()).toBe(200);
    const sent = savedResponse.request().postDataJSON();
    expect(sent).toMatchObject({ description: '보관된 현재 연결은 유지합니다' });
    for (const field of ['cycleId', 'cycle']) expect(sent).not.toHaveProperty(field);
    await waitIssueSaved(panel);
    latest = await snapshot(request); expect(latest.issues.find(value => value.id === issues[1].id)?.cycleId).toBe(item.id);
    expect((await request.post('/api/issues', { data: { projectId: project.id, title: '보관 항목 신규 배정 거절', cycleId: item.id } })).status()).toBe(422);
  } finally { for (const issue of issues) await request.delete(`/api/issues/${issue.id}`); await cleanPlan(request, item.id); }
});

test('완료된 스프린트는 기존 업무에서 확인하고 해제할 수 있으며 새 연결 후보에는 나타나지 않는다', async ({ page, request }) => {
  const { projects: [project] } = await snapshot(request);
  const suffix = randomUUID().slice(0, 8);
  const response = await request.post('/api/planning-items', { data: {
    projectId: project.id, kind: 'cycle', name: `완료할 스프린트 ${suffix}`, status: 'active',
    startDate: dateAt(-7), endDate: dateAt(0),
  } });
  expect(response.status(), await response.text()).toBe(201);
  const cycle = await response.json() as PlanningItem;
  const openCycle = await plan(request, project.id, 'cycle', `새 연결 가능 ${suffix}`);
  const issues: Issue[] = [];
  async function createIssue(title: string, fields: Partial<Issue> = {}) {
    const created = await request.post('/api/issues', { data: { projectId: project.id, title: `${title} ${suffix}`, ...fields } });
    expect(created.status(), await created.text()).toBe(201);
    const issue = await created.json() as Issue;
    issues.push(issue);
    return issue;
  }
  try {
    const linked = await createIssue('기존 연결', { cycleId: cycle.id, status: 'done' });
    const unassigned = await createIssue('아직 연결 안 됨');
    const completionPath = `/api/planning-items/${cycle.id}/complete`;
    const review = await request.post(`${completionPath}/preview`, { data: { expectedVersion: cycle.version, destinationId: null } });
    expect(review.status(), await review.text()).toBe(200);
    const { previewId } = await review.json();
    const completed = await request.post(completionPath, { data: { previewId } });
    expect(completed.status(), await completed.text()).toBe(200);

    await page.goto(`/#/${project.id}/planning/${cycle.id}`);
    const editor = page.getByRole('region', { name: '스프린트 상세', exact: true });
    await expect(editor.getByLabel('계획 상태', { exact: true })).toHaveValue('completed');
    await expect(editor.getByText('완료된 스프린트에는 새 업무를 연결할 수 없습니다.', { exact: false })).toBeVisible();
    await editor.getByRole('button', { name: '업무 연결·해제', exact: true }).click();
    await editor.getByLabel('연결할 업무 검색', { exact: true }).fill(suffix);
    const checkbox = (issue: Issue) => editor.getByRole('checkbox', { name: `${issue.key} 계획 연결`, exact: true });
    await expect(checkbox(linked)).toBeChecked();
    await expect(checkbox(unassigned)).toBeDisabled();

    const panel = page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: '제목', exact: true }) });
    const openIssue = (issue: Issue) => editor.locator('.planning-linked-issue').filter({ hasText: issue.title }).click();
    await openIssue(linked);
    let selector = await openPlanPicker(panel, '스프린트');
    await expect(selector).toHaveValue(cycle.id);
    await expect(selector.locator('option:checked')).toContainText('완료 · 현재 연결');
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: '업무 상세 닫기', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await openIssue(unassigned);
    selector = await openPlanPicker(panel, '스프린트');
    await expect(selector.locator(`option[value="${cycle.id}"]`)).toHaveCount(0);
    await expect(selector.locator(`option[value="${openCycle.id}"]`)).toHaveCount(1);
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: '업무 상세 닫기', exact: true }).click();

    await checkbox(linked).uncheck();
    const applied = page.waitForResponse(result => result.url().endsWith(`/api/planning-items/${cycle.id}/issues`) && result.request().method() === 'POST');
    await editor.getByRole('button', { name: '연결 변경 적용', exact: true }).click();
    expect((await applied).status()).toBe(200);
    await expect.poll(async () => (await snapshot(request)).issues.find(value => value.id === linked.id)?.cycleId).toBeNull();
    // The planning editor blocks navigation until it has reloaded the workspace after the change.
    await expect(page.getByRole('status').filter({ hasText: '1개 업무의 연결을 변경했습니다.' })).toBeVisible();
    await page.goto(`/#/${project.id}/gantt/${cycle.id}`);
    await page.getByRole('button', { name: '업무 추가', exact: true }).click();
    const inlineCycle = page.getByLabel('추가할 업무 스프린트', { exact: true });
    await expect(inlineCycle).toHaveValue('');
    await expect(inlineCycle.locator(`option[value="${cycle.id}"]`)).toHaveCount(0);
    await expect(inlineCycle.locator(`option[value="${openCycle.id}"]`)).toHaveCount(1);
  } finally {
    for (const issue of issues) await request.delete(`/api/issues/${issue.id}`);
    await cleanPlan(request, cycle.id);
    await cleanPlan(request, openCycle.id);
  }
});

test('이름이 변경된 계획을 오래된 업무 편집이 덮어쓰지 않고 canonical ID로 유지한다', async ({ page, request }) => {
  const initial = await snapshot(request), project = initial.projects[0];
  const item = await plan(request, project.id, 'module', `원래 모듈 ${Date.now()}`);
  const issue = await (await request.post('/api/issues', { data: { projectId: project.id, title: `모듈 편집 충돌 ${Date.now()}`, moduleId: item.id } })).json() as Issue;
  try {
    await page.goto(`/#/${project.id}/issues?issue=${issue.id}`);
    const panel = issueDialog(page);
    await expect(await revealIssueProperty(panel, '모듈')).toHaveAccessibleName(`모듈: ${item.name}`);
    const renamed = `${item.name} 최신 이름`;
    expect((await request.patch(`/api/planning-items/${item.id}`, { data: { expectedVersion: item.version, name: renamed } })).ok()).toBeTruthy();
    // The body autosaves against the copy the panel opened. It sends only the body, never the plan name or ID,
    // so even a stale save cannot write the old plan name back.
    const patches: { status: number; body: Record<string, unknown> }[] = [];
    page.on('response', value => {
      if (value.url().endsWith(`/api/issues/${issue.id}`) && value.request().method() === 'PATCH') patches.push({ status: value.status(), body: value.request().postDataJSON() });
    });
    await editIssueBody(panel, '최신 이름을 유지하는 저장');
    await waitIssueSaved(panel);
    await expect.poll(async () => (await snapshot(request)).issues.find(value => value.id === issue.id)?.description).toBe('최신 이름을 유지하는 저장');
    expect(patches.length).toBeGreaterThan(0);
    expect(patches.at(-1)!.status).toBe(200);
    for (const { body } of patches) { expect(body).not.toHaveProperty('module'); expect(body).not.toHaveProperty('moduleId'); }
    await panel.getByLabel('댓글 내용').fill('최신 작업공간을 불러옵니다.'); await panel.getByRole('button', { name: '댓글 등록', exact: true }).click();
    await expect(await revealIssueProperty(panel, '모듈')).toHaveAccessibleName(`모듈: ${renamed}`);
    const moduleSelect = await openPlanPicker(panel, '모듈');
    await expect(moduleSelect).toHaveValue(item.id);
    await expect(moduleSelect.locator('option:checked')).toHaveText(renamed);
    await page.keyboard.press('Escape');
    const stored = (await snapshot(request)).issues.find(value => value.id === issue.id)!; expect(stored.moduleId).toBe(item.id); expect(stored.module).toBe(renamed);
  } finally { await request.delete(`/api/issues/${issue.id}`); await cleanPlan(request, item.id); }
});

test('계획 편집은 검색과 탐색 취소 및 버전 충돌에서 유지되고 저장 중에는 잠긴다', async ({ page, request }) => {
  const initial = await snapshot(request), project = initial.projects[0];
  const item = await plan(request, project.id, 'release', `릴리스 충돌 ${Date.now()}`);
  let release: () => void = () => undefined;
  try {
    await page.goto(`/#/${project.id}/planning`); await page.locator('.planning-kind-tabs button').filter({ hasText: '릴리스' }).click(); await page.locator('.planning-item-card').filter({ hasText: item.name }).click();
    const editor = page.getByRole('region', { name: '릴리스 상세' }), name = editor.getByLabel('계획 이름', { exact: true });
    await name.fill('보존할 릴리스 편집'); await page.getByLabel('계획 항목 검색').fill('검색 결과 없는 문자열'); await expect(name).toHaveValue('보존할 릴리스 편집');
    page.once('dialog', dialog => dialog.dismiss()); await page.locator('.planning-kind-tabs button').filter({ hasText: '스프린트' }).click(); await expect(name).toHaveValue('보존할 릴리스 편집');
    expect((await request.patch(`/api/planning-items/${item.id}`, { data: { expectedVersion: item.version, description: '서버 변경' } })).ok()).toBeTruthy();
    const conflict = page.waitForResponse(value => value.url().endsWith(`/planning-items/${item.id}`) && value.request().method() === 'PATCH'); await editor.getByRole('button', { name: '계획 저장', exact: true }).click(); expect((await conflict).status()).toBe(409); await expect(name).toHaveValue('보존할 릴리스 편집');
    page.once('dialog', dialog => dialog.accept()); await editor.getByRole('button', { name: '최신 정보', exact: true }).click(); await expect(editor.getByLabel('계획 설명', { exact: true })).toHaveValue('서버 변경');
    let reached: () => void = () => undefined; const gate = new Promise<void>(resolve => { release = resolve; }); const intercepted = new Promise<void>(resolve => { reached = resolve; });
    await page.route(`**/api/planning-items/${item.id}`, async route => { if (route.request().method() !== 'PATCH') return route.continue(); const response = await route.fetch(); reached(); await gate; await route.fulfill({ response }); });
    await name.fill('지연 응답 저장'); await editor.getByRole('button', { name: '계획 저장', exact: true }).click(); await intercepted; await expect(name).toBeDisabled(); expect(await page.evaluate(() => window.dispatchEvent(new Event('donefac:navigate', { cancelable: true })))).toBe(false); release(); await expect(name).toBeEnabled(); await expect(name).toHaveValue('지연 응답 저장');
    await name.fill('작업자 변경 전 임시 입력');
    const actor = page.getByLabel('작업자 선택', { exact: true });
    const previousActor = await actor.inputValue(), nextActor = initial.users.find(user => user.id !== previousActor)!;
    page.once('dialog', dialog => dialog.dismiss()); await actor.selectOption(nextActor.id); await expect(actor).toHaveValue(previousActor); await expect(name).toHaveValue('작업자 변경 전 임시 입력');
    page.once('dialog', dialog => dialog.accept()); await actor.selectOption(nextActor.id); await expect(name).toHaveValue('지연 응답 저장');
  } finally { release(); await page.unroute(`**/api/planning-items/${item.id}`); await cleanPlan(request, item.id); }
});

test('연결 업무 상세를 열 때 취소하면 계획 편집을 유지하고 버리면 실제로 초기화한다', async ({ page, request }) => {
  const initial = await snapshot(request), project = initial.projects[0];
  const item = await plan(request, project.id, 'cycle', `상세 탐색 검사 ${Date.now()}`);
  const response = await request.post('/api/issues', { data: { projectId: project.id, title: `계획 상세 탐색 업무 ${Date.now()}`, cycleId: item.id } });
  expect(response.ok()).toBeTruthy();
  const issue = await response.json() as Issue;
  try {
    await page.goto(`/#/${project.id}/planning`);
    await page.locator('.planning-item-card').filter({ hasText: item.name }).click();
    const editor = page.getByRole('region', { name: '스프린트 상세' });
    const name = editor.getByLabel('계획 이름', { exact: true });
    const linkedIssue = editor.locator('.planning-linked-issue').filter({ hasText: issue.title });
    const checkbox = editor.getByRole('checkbox', { name: `${issue.key} 계획 연결`, exact: true });
    const savedName = `${item.name} 저장됨`;
    await name.fill(savedName);
    await editor.getByRole('button', { name: '계획 저장', exact: true }).click();
    await expect(editor.getByRole('button', { name: '계획 저장', exact: true })).toBeDisabled();
    await expect(name).toBeEnabled();

    await name.fill('취소하면 보존할 계획 이름');
    page.once('dialog', dialog => dialog.dismiss());
    await linkedIssue.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(name).toHaveValue('취소하면 보존할 계획 이름');
    page.once('dialog', dialog => dialog.accept());
    await linkedIssue.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: '업무 상세 닫기', exact: true }).click();
    await expect(name).toHaveValue(savedName);
    await expect(editor.getByRole('button', { name: '계획 저장', exact: true })).toBeDisabled();

    await checkbox.uncheck();
    await expect(editor.getByRole('button', { name: '연결 변경 적용', exact: true })).toBeVisible();
    page.once('dialog', dialog => dialog.dismiss());
    await linkedIssue.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(checkbox).not.toBeChecked();
    await expect(editor.getByRole('button', { name: '연결 변경 적용', exact: true })).toBeVisible();
    page.once('dialog', dialog => dialog.accept());
    await linkedIssue.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: '업무 상세 닫기', exact: true }).click();
    await expect(name).toHaveValue(savedName);
    await expect(name).toBeEnabled();
    await expect(checkbox).toBeChecked();
    await expect(editor.getByRole('button', { name: '연결 변경 적용', exact: true })).toHaveCount(0);
    expect((await snapshot(request)).issues.find(value => value.id === issue.id)?.cycleId).toBe(item.id);
  } finally { await request.delete(`/api/issues/${issue.id}`); await cleanPlan(request, item.id); }
});
