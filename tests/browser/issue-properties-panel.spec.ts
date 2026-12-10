import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type APIResponse, type Page } from '@playwright/test';
import type { CustomFieldDefinition, Issue, Project, ProjectIssueSchema, ProjectWorkflow, WorkspaceSnapshot } from '../../shared/types';
import { signInAs } from './auth-helpers';

const issuePath = (issue: Pick<Issue, 'id'>) => `/api/issues/${issue.id}`;

async function read<T>(response: APIResponse, status = 200) {
  expect(response.status(), await response.text()).toBe(status);
  return await response.json() as T;
}

const workspace = async (request: APIRequestContext) => read<WorkspaceSnapshot>(await request.get('/api/workspace'));
const live = async (request: APIRequestContext, issue: Issue) => (await workspace(request)).issues.find(value => value.id === issue.id)!;

async function removeIssue(request: APIRequestContext, issue: Pick<Issue, 'id'>) {
  const removed = await request.delete(issuePath(issue));
  if (removed.ok()) await request.delete(`/api/trash/${(await removed.json()).trashEntryId}`);
}

/** Records the PATCH bodies the page sends for one issue. */
function recordPatches(page: Page, issue: Issue) {
  const bodies: Record<string, unknown>[] = [];
  page.on('request', request => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname === issuePath(issue)) bodies.push(JSON.parse(request.postData() ?? '{}'));
  });
  return bodies;
}

function patchResponse(page: Page, issue: Issue) {
  return page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === issuePath(issue));
}

async function openIssue(page: Page, issue: Issue, actorId: string) {
  await signInAs(page, actorId, { reload: false });
  await page.goto(`/#/${issue.projectId}/issues?issue=${issue.id}`);
  const panel = page.getByRole('dialog', { name: issue.title, exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

test.describe('issue properties panel', () => {
  test('changes priority immediately without a save button', async ({ page, request }) => {
    const { projects: [project], users: [actor] } = await workspace(request);
    const issue = await read<Issue>(await request.post('/api/issues', { data: {
      projectId: project.id, title: `즉시 저장 우선순위 ${randomUUID().slice(0, 8)}`, priority: 'medium',
    } }), 201);
    try {
      const patches = recordPatches(page, issue);
      const panel = await openIssue(page, issue, actor.id);
      const properties = panel.getByRole('region', { name: '업무 속성', exact: true });
      await expect(properties).toBeVisible();
      await properties.getByRole('button', { name: '우선순위: 보통', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '우선순위 선택', exact: true });
      const saved = patchResponse(page, issue);
      await picker.getByRole('button', { name: '높음', exact: true }).click();
      expect((await saved).status()).toBe(200);
      await expect(properties.getByRole('button', { name: '우선순위: 높음', exact: true })).toBeVisible();
      expect(patches).toHaveLength(1);
      expect(patches[0]).toMatchObject({ expectedVersion: issue.version, priority: 'high' });
      expect(Object.keys(patches[0]).sort()).toEqual(['expectedVersion', 'priority', ...('requestId' in patches[0] ? ['expectedRestoreGeneration', 'requestId'] : [])].sort());
      expect((await live(request, issue)).priority).toBe('high');

      await page.reload();
      await expect(page.getByRole('dialog', { name: issue.title, exact: true })
        .getByRole('region', { name: '업무 속성', exact: true })
        .getByRole('button', { name: '우선순위: 높음', exact: true })).toBeVisible();
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('collapses to summary chips and remembers it', async ({ page, request }) => {
    const { projects: [project], users: [actor] } = await workspace(request);
    const issue = await read<Issue>(await request.post('/api/issues', { data: {
      projectId: project.id, title: `요약 칩 ${randomUUID().slice(0, 8)}`, status: 'todo',
      startDate: '2027-04-05', endDate: '2027-04-09',
    } }), 201);
    try {
      const panel = await openIssue(page, issue, actor.id);
      const properties = panel.getByRole('region', { name: '업무 속성', exact: true });
      const chips = panel.getByRole('group', { name: '속성 요약', exact: true });
      await expect(properties).toBeVisible();
      await expect(chips).toHaveCount(0);
      const collapse = panel.getByRole('button', { name: '속성 접기', exact: true });
      await expect(collapse).toHaveAttribute('aria-expanded', 'true');
      await collapse.click();
      await expect(properties).toHaveCount(0);
      await expect(chips.getByRole('button')).toHaveCount(5);
      await expect(chips.getByRole('button', { name: '기간: 2027-04-05 – 2027-04-09', exact: true })).toBeVisible();
      await expect(panel.getByRole('button', { name: '속성 펴기', exact: true })).toHaveAttribute('aria-expanded', 'false');

      await chips.getByRole('button', { name: '상태: 할 일', exact: true }).click();
      const saved = patchResponse(page, issue);
      await page.getByRole('dialog', { name: '상태 선택', exact: true }).getByRole('button', { name: '진행 중', exact: true }).click();
      expect((await saved).status()).toBe(200);
      await expect(chips.getByRole('button', { name: '상태: 진행 중', exact: true })).toBeVisible();
      expect((await live(request, issue)).status).toBe('in_progress');

      await page.reload();
      const reopened = page.getByRole('dialog', { name: issue.title, exact: true });
      await expect(reopened.getByRole('group', { name: '속성 요약', exact: true })).toBeVisible();
      await expect(reopened.getByRole('region', { name: '업무 속성', exact: true })).toHaveCount(0);
      await reopened.getByRole('button', { name: '속성 펴기', exact: true }).click();
      await expect(reopened.getByRole('region', { name: '업무 속성', exact: true })).toBeVisible();
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('360px starts with chips', async ({ page, request }) => {
    await page.setViewportSize({ width: 360, height: 820 });
    const { projects: [project], users: [actor] } = await workspace(request);
    const issue = await read<Issue>(await request.post('/api/issues', { data: {
      projectId: project.id, title: `좁은 화면 속성 ${randomUUID().slice(0, 8)}`,
    } }), 201);
    try {
      const panel = await openIssue(page, issue, actor.id);
      const chips = panel.getByRole('group', { name: '속성 요약', exact: true });
      await expect(chips).toBeVisible();
      await expect(panel.getByRole('region', { name: '업무 속성', exact: true })).toHaveCount(0);
      const box = await panel.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.width).toBeLessThanOrEqual(361); // the slide-in transform leaves sub-pixel widths
      const expand = panel.getByRole('button', { name: '속성 펴기', exact: true });
      await expect(expand).toHaveAttribute('aria-expanded', 'false');
      await expand.click();
      const properties = panel.getByRole('region', { name: '업무 속성', exact: true });
      await expect(properties).toBeVisible();
      await expect(chips).toBeVisible();
      const list = await properties.boundingBox();
      expect(list!.x + list!.width).toBeLessThanOrEqual(361);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('status needing hidden required field opens input step', async ({ page, request }) => {
    const suffix = randomUUID().slice(0, 8);
    const project = await read<Project>(await request.post('/api/projects', { data: {
      key: `P${suffix.toUpperCase()}`, name: `필수 속성 단계 ${suffix}`, color: '#578ca9',
    } }), 201);
    const { users: [actor] } = await workspace(request);
    const schemaPath = `/api/projects/${project.id}/issue-schema`;
    const workflowPath = `/api/projects/${project.id}/workflow`;
    const fields: CustomFieldDefinition[] = [{
      id: 'evidence', name: '완료 증빙', kind: 'text', description: '', required: false, issueTypes: [], options: [], archived: false,
      visibleWhen: { statusIds: ['done'], fieldMatch: null },
    }];
    let issue: Issue | undefined;
    try {
      const schema = await read<ProjectIssueSchema>(await request.get(schemaPath));
      await read(await request.patch(schemaPath, { data: { ...schema, fields, expectedVersion: schema.version } }));
      const workflow = await read<ProjectWorkflow>(await request.get(workflowPath));
      await read(await request.patch(workflowPath, { data: {
        ...workflow, expectedVersion: workflow.version,
        fieldRules: [{ issueType: '*', statusId: 'done', requiredFields: ['custom:evidence'] }],
      } }));
      issue = await read<Issue>(await request.post('/api/issues', { data: {
        projectId: project.id, title: `증빙이 필요한 업무 ${suffix}`, status: 'todo',
      } }), 201);
      const patches = recordPatches(page, issue);
      const panel = await openIssue(page, issue, actor.id);
      const properties = panel.getByRole('region', { name: '업무 속성', exact: true });
      const status = properties.getByRole('button', { name: '상태: 할 일', exact: true });
      const picker = page.getByRole('dialog', { name: '상태 선택', exact: true });

      await status.click();
      await picker.getByRole('button', { name: '완료', exact: true }).click();
      const step = picker.getByRole('group', { name: '필수 속성 입력', exact: true });
      await expect(step).toBeVisible();
      await expect(step.getByLabel('완료 증빙', { exact: true })).toBeVisible();
      await step.getByRole('button', { name: '취소', exact: true }).click();
      await expect(step).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(picker).toHaveCount(0);
      await expect(panel).toBeVisible();
      expect(patches).toHaveLength(0);
      expect((await live(request, issue)).status).toBe('todo');

      await status.click();
      await picker.getByRole('button', { name: '완료', exact: true }).click();
      await step.getByLabel('완료 증빙', { exact: true }).fill('배포 기록 첨부');
      const saved = patchResponse(page, issue);
      await step.getByRole('button', { name: '확인', exact: true }).click();
      expect((await saved).status()).toBe(200);
      await expect(properties.getByRole('button', { name: '상태: 완료', exact: true })).toBeVisible();
      expect(patches).toHaveLength(1);
      expect(patches[0]).toMatchObject({ status: 'done', customFields: { evidence: '배포 기록 첨부' } });
      expect(await live(request, issue)).toMatchObject({ status: 'done', customFields: { evidence: '배포 기록 첨부' } });
    } finally {
      if (issue) await removeIssue(request, issue);
      await request.delete(`/api/projects/${project.id}`);
    }
  });

  test('a custom field save after a conflict on another field keeps the colleague\'s value', async ({ page, request }) => {
    const suffix = randomUUID().slice(0, 8);
    const project = await read<Project>(await request.post('/api/projects', { data: {
      key: `C${suffix.toUpperCase()}`, name: `사용자 필드 충돌 ${suffix}`, color: '#578ca9',
    } }), 201);
    const { users: [actor] } = await workspace(request);
    const schemaPath = `/api/projects/${project.id}/issue-schema`;
    const textField = (id: string, name: string): CustomFieldDefinition => ({
      id, name, kind: 'text', description: '', required: false, issueTypes: [], options: [], archived: false,
    });
    let issue: Issue | undefined;
    try {
      const schema = await read<ProjectIssueSchema>(await request.get(schemaPath));
      await read(await request.patch(schemaPath, { data: {
        ...schema, fields: [textField('impact', '영향 범위'), textField('cause', '원인')], expectedVersion: schema.version,
      } }));
      issue = await read<Issue>(await request.post('/api/issues', { data: { projectId: project.id, title: `사용자 필드 충돌 ${suffix}` } }), 201);
      const patches = recordPatches(page, issue);
      const panel = await openIssue(page, issue, actor.id);
      const properties = panel.getByRole('region', { name: '업무 속성', exact: true });
      await properties.getByRole('button', { name: '속성 더 보기', exact: true }).click();
      await properties.getByRole('button', { name: '원인: 미지정', exact: true }).click();
      await page.getByRole('dialog', { name: '원인 선택', exact: true }).getByLabel('원인', { exact: true }).fill('내가 적은 원인');
      // A colleague fills 원인 while I am typing mine.
      await read(await request.patch(issuePath(issue), { data: { expectedVersion: issue.version, customFields: { cause: '동료가 찾은 원인' } } }));
      await page.getByRole('dialog', { name: '원인 선택', exact: true }).getByRole('button', { name: '적용', exact: true }).click();
      await expect(properties.getByRole('alert')).toContainText('다른 사람이 먼저 이 속성을 바꿨습니다');
      // My failed value stays on screen until I retry or discard it.
      await expect(properties.getByRole('button', { name: '원인: 내가 적은 원인', exact: true })).toBeVisible();

      await properties.getByRole('button', { name: '영향 범위: 미지정', exact: true }).click();
      await page.getByRole('dialog', { name: '영향 범위 선택', exact: true }).getByLabel('영향 범위', { exact: true }).fill('결제 화면');
      const saved = patchResponse(page, issue);
      await page.getByRole('dialog', { name: '영향 범위 선택', exact: true }).getByRole('button', { name: '적용', exact: true }).click();
      expect((await saved).status()).toBe(200);
      expect(patches.at(-1)!.customFields).toEqual({ cause: '동료가 찾은 원인', impact: '결제 화면' });
      expect((await live(request, issue)).customFields).toEqual({ cause: '동료가 찾은 원인', impact: '결제 화면' });
      await properties.getByRole('button', { name: '되돌리기', exact: true }).click();
      await expect(properties.getByRole('button', { name: '원인: 동료가 찾은 원인', exact: true })).toBeVisible();
    } finally {
      if (issue) await removeIssue(request, issue);
      await request.delete(`/api/projects/${project.id}`);
    }
  });

  test('date change with warnings opens schedule review', async ({ page, request }) => {
    const { projects: [project], users: [actor] } = await workspace(request);
    const suffix = randomUUID().slice(0, 8);
    const created: Issue[] = [];
    try {
      const ticket = await read<Issue>(await request.post('/api/issues', { data: {
        projectId: project.id, title: `일정 검토 선행 ${suffix}`, startDate: '2027-05-03', endDate: '2027-05-07',
      } }), 201);
      created.push(ticket);
      const successor = await read<Issue>(await request.post('/api/issues', { data: {
        projectId: project.id, title: `일정 검토 후행 ${suffix}`, startDate: '2027-05-10', endDate: '2027-05-14',
      } }), 201);
      created.push(successor);
      await read(await request.post('/api/dependencies', { data: {
        predecessorId: ticket.id, successorId: successor.id, type: 'FS', lagDays: 0,
      } }), 201);
      const patches = recordPatches(page, ticket);
      const panel = await openIssue(page, ticket, actor.id);
      const properties = panel.getByRole('region', { name: '업무 속성', exact: true });
      await properties.getByRole('button', { name: '종료일: 2027-05-07', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '종료일 선택', exact: true });
      await picker.getByLabel('종료일', { exact: true }).fill('2027-05-12');
      await picker.getByRole('button', { name: '적용', exact: true }).click();
      const review = page.getByRole('dialog', { name: '일정 변경 검토', exact: true });
      await expect(review).toContainText(successor.title);
      expect(patches).toHaveLength(0);
      const saved = patchResponse(page, ticket);
      await review.getByRole('button', { name: '검토한 날짜로 저장', exact: true }).click();
      expect((await saved).status()).toBe(200);
      await expect(review).toHaveCount(0);
      expect(patches).toHaveLength(1);
      expect(patches[0]).toMatchObject({ endDate: '2027-05-12', schedulePreviewId: expect.any(String) });
      await expect(properties.getByRole('button', { name: '종료일: 2027-05-12', exact: true })).toBeVisible();
      expect((await live(request, ticket)).endDate).toBe('2027-05-12');
    } finally {
      for (const issue of created.reverse()) await removeIssue(request, issue);
    }
  });

  test('dates entered in the status step go through schedule review', async ({ page, request }) => {
    const suffix = randomUUID().slice(0, 8);
    const project = await read<Project>(await request.post('/api/projects', { data: {
      key: `Q${suffix.toUpperCase()}`, name: `상태 단계 일정 검토 ${suffix}`, color: '#578ca9',
    } }), 201);
    const { users: [actor] } = await workspace(request);
    const workflowPath = `/api/projects/${project.id}/workflow`;
    const created: Issue[] = [];
    try {
      const workflow = await read<ProjectWorkflow>(await request.get(workflowPath));
      await read(await request.patch(workflowPath, { data: {
        ...workflow, expectedVersion: workflow.version,
        fieldRules: [{ issueType: '*', statusId: 'in_progress', requiredFields: ['endDate'] }],
      } }));
      const ticket = await read<Issue>(await request.post('/api/issues', { data: {
        projectId: project.id, title: `종료일이 필요한 업무 ${suffix}`, status: 'todo', startDate: '2027-06-07',
      } }), 201);
      created.push(ticket);
      const successor = await read<Issue>(await request.post('/api/issues', { data: {
        projectId: project.id, title: `상태 단계 후행 ${suffix}`, startDate: '2027-06-14', endDate: '2027-06-18',
      } }), 201);
      created.push(successor);
      await read(await request.post('/api/dependencies', { data: {
        predecessorId: ticket.id, successorId: successor.id, type: 'FS', lagDays: 0,
      } }), 201);
      const patches = recordPatches(page, ticket);
      const panel = await openIssue(page, ticket, actor.id);
      const properties = panel.getByRole('region', { name: '업무 속성', exact: true });
      await properties.getByRole('button', { name: '상태: 할 일', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '상태 선택', exact: true });
      await picker.getByRole('button', { name: '진행 중', exact: true }).click();
      const step = picker.getByRole('group', { name: '필수 속성 입력', exact: true });
      await step.getByLabel('종료일', { exact: true }).fill('2027-06-16');
      await step.getByRole('button', { name: '확인', exact: true }).click();
      const review = page.getByRole('dialog', { name: '일정 변경 검토', exact: true });
      await expect(review).toContainText(successor.title);
      expect(patches).toHaveLength(0);
      const saved = patchResponse(page, ticket);
      await review.getByRole('button', { name: '검토한 날짜로 저장', exact: true }).click();
      expect((await saved).status()).toBe(200);
      expect(patches).toHaveLength(1);
      expect(patches[0]).toMatchObject({ status: 'in_progress', endDate: '2027-06-16', schedulePreviewId: expect.any(String) });
      await expect(properties.getByRole('button', { name: '상태: 진행 중', exact: true })).toBeVisible();
      expect(await live(request, ticket)).toMatchObject({ status: 'in_progress', endDate: '2027-06-16' });
    } finally {
      for (const issue of created.reverse()) await removeIssue(request, issue);
      await request.delete(`/api/projects/${project.id}`);
    }
  });
});
