import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type APIResponse, type Locator, type Page } from '@playwright/test';
import type { Issue, IssueRelation, ProjectIssueOrder, ProjectWorkflow, WorkflowTransition, WorkspaceSnapshot } from '../../shared/types';
import { editIssueBody, issueProperties, issuePropertyButton, setIssueProperty, waitIssueSaved } from './issue-detail-helpers';

const button = (within: Page | Locator, name: string) => within.getByRole('button', { name, exact: true });
const workflowPath = (projectId: string) => `/api/projects/${projectId}/workflow`;
const orderPath = (projectId: string) => `/api/projects/${projectId}/issue-order`;
const issuePath = (issue: Issue) => `/api/issues/${issue.id}`;
const status = async (pane: Locator) => issuePropertyButton(await issueProperties(pane), '상태');
const dialog = (page: Page, issue: Issue) => page.getByRole('dialog', { name: issue.title, exact: true });
const relations = (pane: Locator) => pane.getByRole('region', { name: '업무 관계', exact: true });
const isGuardedEdge = ({ from, to }: WorkflowTransition) => from === 'todo' && to === 'done';
const edge = (workflow: ProjectWorkflow) => workflow.transitions.find(isGuardedEdge);

async function json<T>(response: Pick<APIResponse, 'status' | 'text' | 'json'>, expected = 200): Promise<T> {
  expect(response.status(), await response.text()).toBe(expected);
  return response.json();
}

async function readWorkspace(request: APIRequestContext) {
  return json<WorkspaceSnapshot>(await request.get('/api/workspace'));
}

function waitPatch(page: Page, path: string) {
  return page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === 'PATCH');
}

/** Picks `label` in the status picker; the status saves at once, so this returns that PATCH's answer. */
async function chooseStatus(page: Page, issue: Issue, label: string) {
  const pending = waitPatch(page, issuePath(issue));
  await (await status(dialog(page, issue))).click();
  await page.getByRole('dialog', { name: '상태 선택', exact: true }).getByRole('button', { name: label, exact: true }).click();
  return pending;
}

/** Accepts the next leave confirmation and gives its message (it should name the status save that was turned down). */
function acceptLeave(page: Page) {
  return page.waitForEvent('dialog').then(async confirmation => {
    const message = confirmation.message();
    await confirmation.accept();
    return message;
  });
}

test('워크플로 전이에서 열린 차단 업무를 해결해야 보드와 상세의 상태를 변경할 수 있다', async ({ page, request }) => {
  test.setTimeout(80_000);
  const { projects: [project, foreign], users: [actor] } = await readWorkspace(request);
  const headers = { 'X-Actor-Id': actor.id };
  const suffix = randomUUID().slice(0, 8);
  const prefix = `열린 차단 검증 ${suffix}`;
  const pendingStatus = `waiting_${suffix}`;
  const terminalStatus = `accepted_${suffix}`;
  const pendingLabel = `승인 대기 ${suffix}`;
  const terminalLabel = `승인 완료 ${suffix}`;
  const description = '승인 이후 확인할 내용';
  const created: Issue[] = [];
  const readWorkflow = async (id: string) => json<ProjectWorkflow>(await request.get(workflowPath(id)));
  const original = await Promise.all([readWorkflow(project.id), readWorkflow(foreign.id)]);
  const [targetWorkflow, sourceWorkflow] = original;
  const readIssue = async (issue: Issue) => (await readWorkspace(request)).issues.find(value => value.id === issue.id);

  async function createIssue(projectId: string, label: string, issueStatus: string) {
    const issue = await json<Issue>(await request.post('/api/issues', {
      headers, data: { projectId, title: `${prefix} ${label}`, status: issueStatus, description, startDate: '2026-11-23', endDate: '2026-11-24' },
    }), 201);
    created.push(issue);
    return issue;
  }

  try {
    await json<ProjectWorkflow>(await request.patch(workflowPath(foreign.id), {
      headers, data: {
        ...sourceWorkflow, expectedVersion: sourceWorkflow.version,
        statuses: [...sourceWorkflow.statuses,
          { id: pendingStatus, label: pendingLabel, category: 'review', color: '#7994a6' },
          { id: terminalStatus, label: terminalLabel, category: 'done', color: '#24895e' },
        ],
        transitions: [...sourceWorkflow.transitions, { from: pendingStatus, to: terminalStatus, issueTypes: [], requiredFields: [] }],
      },
    }));
    const configured = await json<ProjectWorkflow>(await request.patch(workflowPath(project.id), {
      headers, data: {
        ...targetWorkflow, expectedVersion: targetWorkflow.version,
        transitions: targetWorkflow.transitions.map(value => isGuardedEdge(value)
          ? { ...value, requiredFields: [...new Set([...value.requiredFields, 'description'])] } : value),
      },
    }));
    const transition = configured.transitions.findIndex(isGuardedEdge) + 1;
    expect(transition).toBeGreaterThan(0);
    const source = await createIssue(foreign.id, '다른 프로젝트 승인', pendingStatus);
    const target = await createIssue(project.id, '검토 대상', 'todo');
    const anchor = await createIssue(project.id, '완료 열 기준 업무', 'done');
    const relation = await json<IssueRelation>(await request.post(`${issuePath(source)}/relations`, {
      headers, data: { otherIssueId: target.id, type: 'blocks', direction: 'outgoing' },
    }), 201);

    await page.addInitScript(id => localStorage.setItem('donefac.actor', id), actor.id);
    await page.goto(`/#/${project.id}/settings?section=work`);
    const settings = page.getByRole('region', { name: '프로젝트 워크플로 설정', exact: true });
    const transitions = settings.locator('.workflow-tabs button').filter({ hasText: '허용 전이' });
    const requireResolved = settings.getByRole('checkbox', { name: `전이 ${transition} 열린 차단 업무 해결 필요`, exact: true });
    await transitions.click();
    await settings.getByLabel('출발 상태로 전이 필터', { exact: true }).selectOption('todo');
    await expect(requireResolved).not.toBeChecked();
    await requireResolved.check();
    const saving = waitPatch(page, workflowPath(project.id));
    await button(settings, '워크플로 저장').click();
    const guarded = await json<ProjectWorkflow>(await saving);
    expect(edge(guarded)).toMatchObject({ requireResolvedBlockers: true, requiredFields: edge(configured)?.requiredFields });
    expect(guarded.transitions.filter(value => value.requireResolvedBlockers)).toEqual([edge(guarded)]);
    await expect(button(settings, '워크플로 저장')).toBeDisabled();
    await page.reload();
    await transitions.click();
    await expect(requireResolved).toBeChecked();
    expect(edge(await readWorkflow(project.id))).toEqual(edge(guarded));

    await page.setViewportSize({ width: 1800, height: 1000 });
    await page.goto(`/#/${project.id}/issues`);
    await page.getByRole('textbox', { name: '업무 검색', exact: true }).fill(prefix);
    await button(page, '보드').click();
    const card = (issue: Issue) => page.locator(`.issue-board-card[data-issue-id="${issue.id}"]`);
    const originalOrder = await json<ProjectIssueOrder>(await request.get(orderPath(project.id)));
    const moving = waitPatch(page, orderPath(project.id));
    await card(target).dragTo(card(anchor), { targetPosition: { x: 30, y: 8 } });
    const rejectedMove = await moving;
    expect(rejectedMove.status(), await rejectedMove.text()).toBe(422);
    expect(rejectedMove.request().postDataJSON()).toMatchObject({ issueId: target.id, anchorId: anchor.id, status: 'done' });
    await expect(page.getByRole('status', { name: '업무 순서 상태', exact: true })).toContainText('차단');
    await expect(page.locator('.issue-board-column[data-status-id="todo"]').locator(card(target))).toBeVisible();
    expect(await json<ProjectIssueOrder>(await request.get(orderPath(project.id)))).toEqual(originalOrder);
    expect(await readIssue(target)).toEqual(target);

    await page.setViewportSize({ width: 360, height: 820 });
    await card(target).click();
    const targetPanel = dialog(page, target);
    // The status saves at once and is turned down; the chosen status stays on the row with the reason.
    const rejectedSave = await chooseStatus(page, target, '완료');
    expect(await json<{ details: unknown }>(rejectedSave, 422)).toMatchObject({ details: { reason: 'open_issue_blockers' } });
    const targetProperties = await issueProperties(targetPanel);
    await expect(await status(targetPanel)).toHaveAccessibleName('상태: 완료');
    await expect(targetProperties.getByRole('alert')).toContainText('차단');
    expect(await readIssue(target)).toEqual(target);

    const targetRelations = relations(targetPanel);
    await button(targetPanel, '차단 업무 보기').click();
    await expect(targetRelations).toBeFocused();
    await expect(targetRelations.getByText('이 업무가 차단됨', { exact: true })).toBeVisible();
    await expect(targetRelations.getByText('열린 차단 업무', { exact: true })).toBeVisible();
    await expect(targetRelations.getByText(pendingLabel)).toBeVisible();
    const leavingTarget = acceptLeave(page);
    await button(targetRelations, `${source.key} 업무 열기`).click();
    expect(await leavingTarget).toContain('저장하지 못한 속성');

    const sourcePanel = dialog(page, source);
    await expect(sourcePanel).toBeVisible();
    await expect(await status(sourcePanel)).toHaveAccessibleName(`상태: ${pendingLabel}`);
    const resolved = await json<Issue>(await chooseStatus(page, source, terminalLabel));
    expect(resolved.status).toBe(terminalStatus);
    expect(resolved.completedAt).toBeTruthy();
    await relations(sourcePanel).getByRole('button').filter({ hasText: target.title }).click();
    await expect(await status(targetPanel)).toHaveAccessibleName('상태: 할 일');
    // The transition still needs a description. Clearing the body saves at once; the status picker then asks for
    // the description before anything is sent, and the server keeps rejecting the transition without one.
    await editIssueBody(targetPanel, '');
    await waitIssueSaved(targetPanel);
    const emptied = (await readIssue(target))!;
    expect(emptied).toMatchObject({ description: '', status: 'todo', version: target.version + 1 });
    const unguarded = await request.patch(issuePath(target), { headers, data: { status: 'done', expectedVersion: emptied.version } });
    expect((await json<{ details: { requiredFields: string[] } }>(unguarded, 422)).details.requiredFields).toContain('description');
    await (await status(targetPanel)).click();
    const picker = page.getByRole('dialog', { name: '상태 선택', exact: true });
    await picker.getByRole('button', { name: '완료', exact: true }).click();
    const step = picker.getByRole('group', { name: '필수 속성 입력', exact: true });
    await step.getByRole('button', { name: '확인', exact: true }).click();
    await expect(step.getByRole('alert')).toContainText('필수 속성');
    expect(await readIssue(target)).toEqual(emptied);

    await step.getByRole('textbox', { name: '설명', exact: true }).fill(description);
    const completing = waitPatch(page, issuePath(target));
    await step.getByRole('button', { name: '확인', exact: true }).click();
    const completed = await json<Issue>(await completing);
    expect(completed).toMatchObject({ id: target.id, status: 'done', description, version: emptied.version + 1, startDate: target.startDate, endDate: target.endDate });
    expect(completed.completedAt).toBeTruthy();
    expect(await readIssue(target)).toEqual(completed);
    expect(await json<IssueRelation[]>(await request.get(`${issuePath(target)}/relations`))).toContainEqual(relation);

    await expect(await status(targetPanel)).toHaveAccessibleName('상태: 완료');
    await expect(targetProperties.getByRole('alert')).toHaveCount(0);
    await page.goto(`/#/${project.id}/settings?section=work`);
    await transitions.click();
    await requireResolved.uncheck();
    const clearing = waitPatch(page, workflowPath(project.id));
    await button(settings, '워크플로 저장').click();
    const cleared = await json<ProjectWorkflow>(await clearing);
    expect(edge(cleared)?.requireResolvedBlockers).not.toBe(true);
    expect(edge(cleared)?.requiredFields).toEqual(edge(configured)?.requiredFields);
  } finally {
    try {
      // Clear the synthetic issue and its trash entry before restoring the configuration it referenced.
      for (const issue of created.reverse()) {
        const removed = await request.delete(issuePath(issue), { headers });
        if (!removed.ok()) continue;
        const { trashEntryId } = await removed.json() as { trashEntryId: string };
        await request.delete(`/api/trash/${trashEntryId}`, { headers });
      }
    } finally {
      for (const baseline of original) {
        const current = await readWorkflow(baseline.projectId);
        if (current.version === baseline.version) continue;
        await json<ProjectWorkflow>(await request.patch(workflowPath(baseline.projectId), {
          headers, data: {
            ...baseline, expectedVersion: current.version,
            transitions: baseline.transitions.map(value => ({ ...value, requireResolvedBlockers: value.requireResolvedBlockers === true })),
          },
        }));
      }
    }
  }
});

test('워크플로 전이에서 열린 하위 업무를 완료한 뒤 상위 업무를 완료할 수 있다', async ({ page, request }) => {
  const { projects: [project], users: [actor] } = await readWorkspace(request);
  const headers = { 'X-Actor-Id': actor.id };
  const path = workflowPath(project.id);
  const baseline = await json<ProjectWorkflow>(await request.get(path));
  const isCompletion = ({ from, to }: WorkflowTransition) => from === 'in_progress' && to === 'done';
  const transition = baseline.transitions.findIndex(isCompletion) + 1;
  expect(transition).toBeGreaterThan(0);
  const suffix = randomUUID().slice(0, 8);
  const created: Issue[] = [];

  async function createIssue(title: string, parentId: string | null = null) {
    const issue = await json<Issue>(await request.post('/api/issues', {
      headers, data: { projectId: project.id, title: `${title} ${suffix}`, status: 'in_progress', parentId },
    }), 201);
    created.push(issue);
    return issue;
  }

  try {
    const parent = await createIssue('종료할 상위 업무');
    const child = await createIssue('진행 중인 하위 업무', parent.id);
    await page.setViewportSize({ width: 360, height: 820 });
    await page.addInitScript(id => localStorage.setItem('donefac.actor', id), actor.id);
    await page.goto(`/#/${project.id}/settings?section=work`);
    const settings = page.getByRole('region', { name: '프로젝트 워크플로 설정', exact: true });
    const transitions = settings.locator('.workflow-tabs button').filter({ hasText: '허용 전이' });
    const requireClosed = settings.getByRole('checkbox', { name: `전이 ${transition} 하위 업무 종료 필요`, exact: true });
    await transitions.click();
    await settings.getByLabel('출발 상태로 전이 필터', { exact: true }).selectOption('in_progress');
    await expect(requireClosed).not.toBeChecked();
    await requireClosed.check();
    const saving = waitPatch(page, path);
    await button(settings, '워크플로 저장').click();
    const guarded = await json<ProjectWorkflow>(await saving);
    expect(guarded.transitions.filter(value => value.requireClosedSubtasks)).toEqual([
      { ...baseline.transitions[transition - 1], requireClosedSubtasks: true },
    ]);
    await expect(button(settings, '워크플로 저장')).toBeDisabled();
    await page.reload();
    await transitions.click();
    await expect(requireClosed).toBeChecked();

    await page.goto(`/#/${project.id}/issues?issue=${parent.id}`);
    const parentPanel = dialog(page, parent);
    const rejected = await json<{ error: string }>(await chooseStatus(page, parent, '완료'), 422);
    expect(rejected.error).toBe('열린 하위 업무를 먼저 완료하거나 취소해 주세요.');
    const parentProperties = await issueProperties(parentPanel);
    await expect(parentProperties.getByRole('alert')).toContainText(rejected.error);
    await expect(await status(parentPanel)).toHaveAccessibleName('상태: 완료');
    expect((await readWorkspace(request)).issues.find(value => value.id === parent.id)).toEqual(parent);

    const leavingParent = acceptLeave(page);
    await parentPanel.getByRole('region', { name: '하위 업무', exact: true }).getByRole('button').filter({ hasText: child.title }).click();
    expect(await leavingParent).toContain('저장하지 못한 속성');
    const childPanel = dialog(page, child);
    await expect(childPanel).toBeVisible();
    await setIssueProperty(childPanel, '상태', '완료');
    const completedChild = (await readWorkspace(request)).issues.find(value => value.id === child.id)!;
    expect(completedChild).toMatchObject({ id: child.id, parentId: parent.id, status: 'done' });
    expect(completedChild.completedAt).toBeTruthy();

    await button(childPanel, `상위 업무 · ${parent.key} ${parent.title}`).click();
    await expect(await status(parentPanel)).toHaveAccessibleName('상태: 진행 중');
    const completedParent = await json<Issue>(await chooseStatus(page, parent, '완료'));
    expect(completedParent).toMatchObject({ id: parent.id, status: 'done', version: parent.version + 1 });
    expect(completedParent.completedAt).toBeTruthy();
    await expect(await status(parentPanel)).toHaveAccessibleName('상태: 완료');
    await expect((await issueProperties(parentPanel)).getByRole('alert')).toHaveCount(0);

    await page.goto(`/#/${project.id}/settings?section=work`);
    await transitions.click();
    await requireClosed.uncheck();
    const clearing = waitPatch(page, path);
    await button(settings, '워크플로 저장').click();
    const cleared = await json<ProjectWorkflow>(await clearing);
    expect(cleared.transitions.find(isCompletion)).toEqual(baseline.transitions[transition - 1]);
  } finally {
    try {
      for (const issue of created.reverse()) {
        const removed = await request.delete(issuePath(issue), { headers });
        if (!removed.ok()) continue;
        const { trashEntryId } = await removed.json() as { trashEntryId: string };
        await request.delete(`/api/trash/${trashEntryId}`, { headers });
      }
    } finally {
      const current = await json<ProjectWorkflow>(await request.get(path));
      if (current.version !== baseline.version) {
        await json<ProjectWorkflow>(await request.patch(path, {
          headers, data: {
            ...baseline, expectedVersion: current.version,
            transitions: baseline.transitions.map(value => ({ ...value, requireClosedSubtasks: value.requireClosedSubtasks === true })),
          },
        }));
      }
    }
  }
});
