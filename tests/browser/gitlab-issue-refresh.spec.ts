import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type APIResponse, type Response } from '@playwright/test';
import type { AutomationRule, GitlabIssueRefreshResult, GitlabLink, GitlabSettings, GitlabSyncResult, Issue, IssueAutomationRunPage, Project, ProjectWorkflow, WorkspaceSnapshot } from '../../shared/types';
import { issueDialog, issueProperties, issuePropertyButton, setIssueProperty, waitIssueSaved } from './issue-detail-helpers';

const settingsPath = '/api/integrations/gitlab';
const rulesPath = '/api/automation-rules';

async function json<T>(response: APIResponse | Response, expected = 200): Promise<T> {
  const body = await response.text();
  expect(response.status(), body).toBe(expected);
  return JSON.parse(body) as T;
}

test('360px 티켓에서 GitLab 상태 확인으로 누락된 병합을 읽고 한 항목의 조회 실패에서 복구한다', async ({ page, request }) => {
  test.setTimeout(75_000);
  const unique = randomUUID();
  const token = `synthetic-gitlab-read-${unique}`;
  const secret = `synthetic-gitlab-webhook-${unique}`;
  const upstreamError = `upstream-only-error-${unique}`;
  const repositoryId = 42;
  const repositoryPath = 'team/review/checkout';
  const apiPath = `/forge/api/v4/projects/${repositoryId}`;
  const mrPath = `${apiPath}/merge_requests/11`;
  const pipelinePath = `${apiPath}/pipelines/802`;
  const epoch = Date.now() - 60_000;
  const at = (seconds: number) => new Date(epoch + seconds * 1000).toISOString();
  const workspace = async () => json<WorkspaceSnapshot>(await request.get('/api/workspace'));
  const settings = async () => json<GitlabSettings>(await request.get(settingsPath));
  const { projects: [project] } = await workspace();
  const original = await settings();
  expect(original.baseUrl).toBe('');
  const createIssue = async (subject: string) => json<Issue>(await request.post('/api/issues', {
    data: { projectId: project.id, title: `${subject} ${unique.slice(0, 8)}` },
  }), 201);
  const issue = await createIssue('병합 상태 확인');
  const other = await createIssue('별도 개발 활동');
  const mergeTitle = `${issue.key} 변경 검토`;
  const stalePipeline = '실행 중';
  const branch = `feature/${issue.key}`;
  const runHistoryPath = `/api/automation-runs?projectId=${encodeURIComponent(project.id)}`;
  const refreshPath = `/api/issues/${issue.id}/gitlab-links/refresh`;
  const calls: { path: string; method?: string; token?: string | string[] }[] = [];
  let baseUrl = '';
  let pipelineUnavailable = true;
  let releaseMerge: () => void = () => {};
  const heldMerge = new Promise<void>(resolve => { releaseMerge = resolve; });
  const repoUrl = () => `${baseUrl}/${repositoryPath}`;
  const mrUrl = (iid: number) => `${repoUrl()}/-/merge_requests/${iid}`;
  const pipelineUrl = () => `${repoUrl()}/-/pipelines/802`;
  const mock = createServer((incoming, response) => {
    const path = new URL(incoming.url ?? '/', 'http://fixture.test').pathname;
    calls.push({ path, method: incoming.method, token: incoming.headers['private-token'] });
    response.setHeader('Content-Type', 'application/json');
    if (path === apiPath) {
      response.end(JSON.stringify({ id: repositoryId, path_with_namespace: repositoryPath, web_url: repoUrl() }));
    } else if (path === mrPath) {
      void heldMerge.then(() => {
        if (!response.destroyed) response.end(JSON.stringify({ id: 744, iid: 11, project_id: repositoryId,
          target_project_id: repositoryId, title: mergeTitle, state: 'merged', source_branch: branch,
          updated_at: at(20), web_url: mrUrl(11) }));
      });
    } else if (path === pipelinePath) {
      if (pipelineUnavailable) response.writeHead(503).end(JSON.stringify({ message: `${upstreamError} ${token}` }));
      else response.end(JSON.stringify({ id: 802, project_id: repositoryId, status: 'success', ref: branch,
        updated_at: at(21), web_url: pipelineUrl() }));
    } else {
      response.writeHead(404).end('{}');
    }
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  baseUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/forge`;
  let rule: AutomationRule | undefined;
  try {
    await json(await request.patch(settingsPath, { data: {
      expectedVersion: original.version, baseUrl, projectIds: [repositoryId], token, webhookSecret: secret,
    } }));
    rule = await json<AutomationRule>(await request.post(rulesPath, { data: {
      projectId: project.id, name: `병합 후 완료 ${unique.slice(0, 8)}`, enabled: true, trigger: 'merge_request.merged',
      gitlabProjectIds: [repositoryId], branchPattern: branch, issueTypes: [], fromStatuses: [issue.status], toStatusId: 'done',
    } }), 201);
    expect(rule.enabled).toBe(true);

    const webhook = async (kind: 'merge_request' | 'pipeline', attributes: object) =>
      json<{ linked: number }>(await request.post(`${settingsPath}/webhook`, {
        headers: { 'X-Gitlab-Token': secret, 'webhook-id': randomUUID() },
        data: { object_kind: kind, project: { id: repositoryId, web_url: repoUrl() }, object_attributes: attributes },
      }));
    await expect(webhook('merge_request', {
      id: 744, iid: 11, target_project_id: repositoryId, title: mergeTitle, state: 'opened', action: 'open',
      source_branch: branch, url: mrUrl(11), updated_at: at(1),
    })).resolves.toMatchObject({ linked: 1 });
    await expect(webhook('pipeline', {
      id: 802, status: 'running', ref: branch, url: pipelineUrl(), updated_at: at(2),
    })).resolves.toMatchObject({ linked: 1 });
    await expect(webhook('merge_request', {
      id: 745, iid: 12, target_project_id: repositoryId, title: `${other.key} 별도 검토`, state: 'opened', action: 'open',
      source_branch: `feature/${other.key}`, url: mrUrl(12), updated_at: at(3),
    })).resolves.toMatchObject({ linked: 1 });

    const before = await workspace();
    const merge = before.gitlabLinks.find(link => link.issueId === issue.id && link.kind === 'merge_request')!;
    const pipeline = before.gitlabLinks.find(link => link.issueId === issue.id && link.kind === 'pipeline')!;
    const unrelated = before.gitlabLinks.find(link => link.issueId === other.id)!;
    expect(merge).toMatchObject({ state: 'opened' });
    expect(pipeline).toMatchObject({ state: 'running' });
    expect(unrelated).toMatchObject({ iid: 12, state: 'opened' });
    const runs = await json(await request.get(runHistoryPath));

    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`/#/${project.id}/issues?issue=${issue.id}`);
    const panel = issueDialog(page);
    const gitlab = panel.getByRole('region', { name: 'GitLab', exact: true });
    const refresh = gitlab.getByRole('button', { name: 'GitLab에서 상태 확인', exact: true });
    const issueTitle = panel.getByRole('textbox', { name: '제목', exact: true });
    const comment = panel.getByRole('textbox', { name: '댓글 내용', exact: true });
    const mr = gitlab.getByRole('region', { name: 'MR', exact: true }).getByRole('listitem');
    const pipelineRow = gitlab.getByRole('region', { name: '파이프라인', exact: true }).getByRole('listitem');
    await expect(mr).toHaveAttribute('data-gitlab-state', 'opened');
    await expect(pipelineRow).toContainText(stalePipeline);
    // The title saves on its own now; the comment stays an unsent draft through the GitLab checks.
    await issueTitle.fill('저장한 티켓 제목');
    await waitIssueSaved(panel);
    await comment.fill('전송하지 않은 댓글 본문');
    expect(calls).toEqual([]);

    const result = () => page.waitForResponse(response => new URL(response.url()).pathname === refreshPath &&
      response.request().method() === 'POST');
    const first = result();
    await refresh.press('Enter');
    await expect.poll(() => calls.some(call => call.path === mrPath)).toBe(true);
    await expect(refresh).toBeDisabled();
    await expect(gitlab.getByRole('button', { name: 'GitLab 링크 추가', exact: true })).toBeDisabled();
    releaseMerge();

    const partial = await first;
    expect(partial.request().postDataJSON()).toEqual({});
    const checked = await json<GitlabIssueRefreshResult>(partial);
    expect(checked.links).toMatchObject([{ id: merge.id, state: 'merged' }]);
    expect(checked.failures).toMatchObject([{ linkId: pipeline.id, message: expect.stringContaining('503') }]);
    expect(JSON.stringify(checked)).not.toContain(upstreamError);
    expect(JSON.stringify(checked)).not.toContain(token);
    await expect(mr).toHaveAttribute('data-gitlab-state', 'merged');
    await expect(pipelineRow).toHaveAttribute('data-gitlab-state', 'running');
    await expect(gitlab.getByRole('status').filter({ hasText: 'GitLab 활동' })).toContainText('1건은 확인하지 못했습니다.');
    const failures = gitlab.getByRole('list', { name: '확인하지 못한 활동', exact: true });
    await expect(failures.getByRole('listitem')).toHaveCount(1);
    await expect(failures).toContainText('503');
    await expect(failures).not.toContainText(upstreamError);
    await expect(failures).not.toContainText(token);
    await expect(refresh).toBeEnabled();
    await expect(refresh).toBeFocused();
    await expect(issueTitle).toHaveValue('저장한 티켓 제목');
    await expect(comment).toHaveValue('전송하지 않은 댓글 본문');

    let failWorkspaceRead = false;
    let failedWorkspaceReads = 0;
    await page.route('**/api/workspace', async route => {
      if (failWorkspaceRead && route.request().method() === 'GET') {
        failWorkspaceRead = false;
        failedWorkspaceReads++;
        await route.fulfill({ status: 503, json: { error: '합성 작업 공간 조회 실패' } });
      } else await route.continue();
    });
    await page.route(`**${refreshPath}`, async route => {
      const response = await route.fetch();
      if (response.ok()) failWorkspaceRead = true;
      await route.fulfill({ response });
    });
    pipelineUnavailable = false;
    const retrying = result();
    await refresh.click();
    expect((await retrying).status()).toBe(200);
    await expect(pipelineRow).toHaveAttribute('data-gitlab-state', 'success');
    await expect(failures).toHaveCount(0);
    const workspaceError = gitlab.getByRole('alert').filter({ hasText: '작업 공간을 다시 불러오지 못했습니다.' });
    await expect(workspaceError).toContainText('확인한 GitLab 상태를 저장했습니다.');
    expect(failedWorkspaceReads).toBe(1);

    const checkedCalls = calls.length;
    await gitlab.getByRole('button', { name: 'GitLab 활동 새로고침', exact: true }).click();
    await expect(workspaceError).toHaveCount(0);
    await expect(pipelineRow).toHaveAttribute('data-gitlab-state', 'success');
    expect(calls).toHaveLength(checkedCalls);
    await expect(issueTitle).toHaveValue('저장한 티켓 제목');
    await expect(comment).toHaveValue('전송하지 않은 댓글 본문');

    const saved = await workspace();
    expect(saved.gitlabLinks.find(link => link.id === merge.id)).toMatchObject({ state: 'merged' });
    expect(saved.gitlabLinks.find(link => link.id === pipeline.id)).toMatchObject({ state: 'success' });
    expect(saved.gitlabLinks.find(link => link.id === unrelated.id)).toEqual(unrelated);
    // Only the title save changed the issue; the GitLab checks left its status alone.
    expect(saved.issues.find(value => value.id === issue.id)).toMatchObject({ title: '저장한 티켓 제목', status: issue.status, version: issue.version + 1 });
    await expect(issuePropertyButton(await issueProperties(panel), '상태')).toHaveAccessibleName('상태: 할 일');
    expect(await json(await request.get(runHistoryPath))).toEqual(runs);
    expect(new Set(calls.map(call => call.path))).toEqual(new Set([apiPath, mrPath, pipelinePath]));
    expect(calls.every(call => call.method === 'GET' && call.token === token)).toBe(true);
  } finally {
    releaseMerge();
    try {
      if (rule) await request.delete(`${rulesPath}/${rule.id}?expectedVersion=${rule.version}`);
      for (const item of [issue, other]) {
        const deleted = await request.delete(`/api/issues/${item.id}`);
        if (deleted.ok()) {
          const { trashEntryId } = await deleted.json() as { trashEntryId: string };
          await request.delete(`/api/trash/${trashEntryId}`);
        }
      }
      const current = await settings();
      if (current.baseUrl === baseUrl) await json(await request.patch(settingsPath, { data: {
        expectedVersion: current.version, baseUrl: '', projectIds: [], token: '', webhookSecret: '', signingToken: '',
      } }));
    } finally {
      mock.closeAllConnections();
      await new Promise<void>(resolve => mock.close(() => resolve()));
    }
  }
});

test('360px 티켓의 GitLab 상태 제안을 검토하고 초안과 워크플로 조건을 유지해 저장한다', async ({ page, request }) => {
  test.setTimeout(100_000);
  const unique = randomUUID();
  const repositoryId = 42;
  const pipelineId = 953;
  const token = `synthetic-pipeline-review-${unique}`;
  const secret = `synthetic-pipeline-suggestion-${unique}`;
  const workspace = async () => json<WorkspaceSnapshot>(await request.get('/api/workspace'));
  const settings = async () => json<GitlabSettings>(await request.get(settingsPath));
  const { users: [editor, automationActor] } = await workspace();
  const original = await settings();
  expect(original.baseUrl).toBe('');
  const projectKey = `GR${unique.slice(0, 7).toUpperCase()}`;
  const project = await json<Project>(await request.post('/api/projects', { data: { key: projectKey, name: `${projectKey} GitLab 상태 검토` } }), 201);
  const workflowPath = `/api/projects/${project.id}/workflow`;
  const workflow = await json<ProjectWorkflow>(await request.get(workflowPath));
  await json<ProjectWorkflow>(await request.patch(workflowPath, { data: { ...workflow, expectedVersion: workflow.version,
    fieldRules: [{ issueType: '*', statusId: 'done', requiredFields: ['description'] }],
  } }));
  const issue = await json<Issue>(await request.post('/api/issues', {
    data: { projectId: project.id, title: `파이프라인 완료 검토 ${unique.slice(0, 8)}`, status: 'todo' },
  }), 201);
  const issuePath = `/api/issues/${issue.id}`;
  const linksPath = `${issuePath}/gitlab-links`;
  const refreshPath = `${linksPath}/refresh`;
  const history = async () => json<IssueAutomationRunPage>(await request.get(`${issuePath}/automation-runs`));
  const branch = `feature/${issue.key}-review`;
  const repositoryPath = 'team/review/pipeline-suggestion';
  const endpoint = `/forge/api/v4/projects/${repositoryId}`;
  const originalReadAt = new Date(Date.now() - 60_000).toISOString();
  const sha = 'b'.repeat(40);
  let finishedAt: string | undefined;
  let baseUrl = '';
  const repositoryUrl = () => `${baseUrl}/${repositoryPath}`;
  const pipelineUrl = () => `${repositoryUrl()}/-/pipelines/${pipelineId}`;
  const pipeline = () => ({ id: pipelineId, project_id: repositoryId, status: finishedAt ? 'success' : 'running',
    ref: branch, sha, source: 'push', tag: false, updated_at: finishedAt ?? originalReadAt,
    finished_at: finishedAt, web_url: pipelineUrl() });
  const mock = createServer((incoming, response) => {
    const url = new URL(incoming.url ?? '/', 'http://fixture.test');
    const path = url.pathname;
    response.setHeader('Content-Type', 'application/json');
    if (incoming.method !== 'GET' || incoming.headers['private-token'] !== token) {
      response.writeHead(401).end('{}');
    } else if (path === endpoint) {
      response.end(JSON.stringify({ id: repositoryId, path_with_namespace: repositoryPath, web_url: repositoryUrl() }));
    } else if (path === `${endpoint}/pipelines/${pipelineId}`) {
      response.end(JSON.stringify(pipeline()));
    } else if (path === `${endpoint}/pipelines` && url.searchParams.get('ref') === branch && url.searchParams.get('source') === 'push') {
      response.end(JSON.stringify([pipeline()]));
    } else response.writeHead(404).end('{}');
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  baseUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/forge`;
  let rule: AutomationRule | undefined;
  try {
    const connected = await json<GitlabSettings>(await request.patch(settingsPath, { data: {
      expectedVersion: original.version, baseUrl, projectIds: [repositoryId], token, webhookSecret: secret,
    } }));
    rule = await json<AutomationRule>(await request.post(rulesPath, { data: {
      projectId: project.id, name: `파이프라인 완료 확인 ${unique.slice(0, 8)}`, enabled: true, trigger: 'pipeline.succeeded',
      gitlabProjectIds: [repositoryId], branchPattern: branch, issueTypes: [], fromStatuses: ['todo'], toStatusId: 'done', actorId: automationActor.id,
    } }), 201);
    const attached = await json<GitlabLink>(await request.post(linksPath, { data: {
      repositoryId, url: pipelineUrl(), expectedSettingsVersion: connected.version,
    } }), 201);
    const runsBefore = await history();
    expect(runsBefore.items).toEqual([]);

    await page.setViewportSize({ width: 360, height: 820 });
    await page.addInitScript(actorId => localStorage.setItem('donefac.actor', actorId), editor.id);
    await page.goto(`/#/${project.id}/issues?issue=${issue.id}`);
    const panel = issueDialog(page);
    const gitlab = panel.getByRole('region', { name: 'GitLab', exact: true });
    const refresh = gitlab.getByRole('button', { name: 'GitLab에서 상태 확인', exact: true });
    const suggestion = gitlab.getByRole('region', { name: 'GitLab 상태 변경 제안', exact: true });
    const stage = suggestion.getByRole('button', { name: '목표 상태로 편집', exact: true });
    const title = panel.getByRole('textbox', { name: '제목', exact: true });
    const comment = panel.getByRole('textbox', { name: '댓글 내용', exact: true });
    const picker = page.getByRole('dialog', { name: '상태 선택', exact: true });
    const step = picker.getByRole('group', { name: '필수 속성 입력', exact: true });
    const description = step.getByRole('textbox', { name: '설명', exact: true });
    const confirm = step.getByRole('button', { name: '확인', exact: true });
    const draftTitle = '검토 중인 새 티켓 제목';
    const draftComment = '아직 보내지 않은 댓글';
    const neededDescription = '파이프라인 결과 및 완료 조건을 확인했습니다.';
    await expect(refresh).toBeEnabled({ timeout: 25_000 });
    await expect(suggestion).toHaveCount(0);
    // The title saves on its own now, before any status is checked; the comment stays an unsent draft.
    await title.fill(draftTitle);
    await waitIssueSaved(panel);
    await comment.fill(draftComment);
    const titled = (await workspace()).issues.find(item => item.id === issue.id)!;
    expect(titled).toMatchObject({ title: draftTitle, status: 'todo', version: issue.version + 1 });
    const status = issuePropertyButton(await issueProperties(panel), '상태');

    const checkStatus = async () => {
      finishedAt = new Date().toISOString();
      const response = page.waitForResponse(value => new URL(value.url()).pathname === refreshPath && value.request().method() === 'POST');
      await refresh.click();
      const result = await json<GitlabIssueRefreshResult>(await response);
      expect(result.links).toEqual(expect.arrayContaining([expect.objectContaining({ id: attached.id, state: 'success' })]));
      if (result.statusReview?.kind !== 'suggestion') throw new Error('확인된 파이프라인 상태 제안이 없습니다.');
      expect(result.statusReview.suggestion.blockReason).toContain('설명');
      expect(result.statusReview.suggestion.evidence.occurredAt).toBe(finishedAt);
      await expect(stage).toBeEnabled();
      return result.statusReview.suggestion.token;
    };
    const tokenForEarlierCopy = await checkStatus();
    await expect(suggestion).toContainText(rule.name);
    await expect(suggestion).toContainText('완료');
    await expect(suggestion).toContainText('설명');
    await expect(status).toHaveAccessibleName('상태: 할 일');
    expect((await workspace()).issues.find(item => item.id === issue.id)).toEqual(titled);
    expect(await history()).toEqual({ ...runsBefore, issueVersion: titled.version });

    // A status change saves at once: moving away hides the proposal, and moving back does not revive it,
    // because the proposal was read for an older copy of the issue.
    await setIssueProperty(panel, '상태', '진행 중');
    await expect(stage).toHaveCount(0);
    await setIssueProperty(panel, '상태', '할 일');
    await expect(suggestion).toHaveCount(0);
    const reverted = (await workspace()).issues.find(item => item.id === issue.id)!;
    expect(reverted).toMatchObject({ title: draftTitle, status: 'todo', version: titled.version + 2 });
    const tokenForFirstReview = await checkStatus();
    expect(tokenForFirstReview).not.toBe(tokenForEarlierCopy);

    // 완료 needs a description, so staging the proposal opens the required-field step before anything is sent.
    const sent: unknown[] = [];
    page.on('request', value => { if (new URL(value.url()).pathname === issuePath && value.method() === 'PATCH') sent.push(value.postDataJSON()); });
    await stage.click();
    await expect(step).toBeVisible();
    await expect(description).toBeFocused();
    await expect(step).toBeInViewport({ ratio: 1 });
    await expect(title).toHaveValue(draftTitle);
    await expect(comment).toHaveValue(draftComment);
    await confirm.click();
    await expect(step.getByRole('alert')).toContainText('필수 속성');
    expect(sent).toEqual([]);
    await description.fill(neededDescription);

    rule = await json<AutomationRule>(await request.patch(`${rulesPath}/${rule.id}`, { data: {
      expectedVersion: rule.version, name: '새로 저장한 파이프라인 완료 규칙',
    } }));
    const saveTicket = async () => {
      const response = page.waitForResponse(value => new URL(value.url()).pathname === issuePath && value.request().method() === 'PATCH');
      await confirm.click();
      return response;
    };
    const expired = await saveTicket();
    expect(expired.request().postDataJSON()).toMatchObject({ status: 'done', description: neededDescription, gitlabStatusSuggestionToken: tokenForFirstReview });
    expect(await json(expired, 409)).toMatchObject({ details: { reason: 'gitlab_status_suggestion_stale' } });
    await expect(page.getByRole('status').filter({ hasText: '다시 확인' })).toBeVisible();
    await expect(status).toHaveAccessibleName('상태: 할 일');
    await expect(suggestion).toHaveCount(0);
    await expect(title).toHaveValue(draftTitle);
    await expect(comment).toHaveValue(draftComment);
    expect((await workspace()).issues.find(item => item.id === issue.id)).toEqual(reverted);

    // The description typed into the rejected step comes back when the fresh proposal is staged.
    const tokenForCurrentReview = await checkStatus();
    await expect(suggestion).toContainText(rule.name);
    await stage.click();
    await expect(description).toHaveValue(neededDescription);
    const committed = await saveTicket();
    expect((await json<Issue>(committed)).status).toBe('done');
    expect(committed.request().postDataJSON()).toMatchObject({ description: neededDescription, gitlabStatusSuggestionToken: tokenForCurrentReview });
    await expect(status).toHaveAccessibleName('상태: 완료');
    await expect(comment).toHaveValue(draftComment);
    const saved = await workspace();
    expect(saved.issues.find(item => item.id === issue.id)).toMatchObject({ title: draftTitle, description: neededDescription, status: 'done', version: reverted.version + 1 });
    expect(saved.activities.filter(activity => activity.resourceId === issue.id).at(-1)?.actorId).toBe(editor.id);
    expect((await history()).items).toEqual(runsBefore.items);
  } finally {
    try {
      if (rule) await request.delete(`${rulesPath}/${rule.id}?expectedVersion=${rule.version}`);
      const current = await settings();
      if (current.baseUrl === baseUrl) await json(await request.patch(settingsPath, { data: {
        expectedVersion: current.version, baseUrl: '', projectIds: [], token: '', webhookSecret: '', signingToken: '',
      } }));
      const removed = await request.delete(issuePath);
      if (removed.ok()) {
        const { trashEntryId } = await removed.json() as { trashEntryId: string };
        await request.delete(`/api/trash/${trashEntryId}`);
      }
    } finally {
      mock.closeAllConnections();
      await new Promise<void>(resolve => mock.close(() => resolve()));
    }
  }
});

test('360px 티켓에서 동기화한 열린 MR로 상태를 검토하고 저장 직전에 다시 확인한다', async ({ page, request }) => {
  test.setTimeout(90_000);
  const suffix = randomUUID().slice(0, 8);
  const token = `synthetic-open-review-${randomUUID()}`;
  const secret = `synthetic-open-review-hook-${randomUUID()}`;
  const repositoryId = 42;
  const repositoryPath = 'team/review/historical-open';
  const repoRead = `/forge/api/v4/projects/${repositoryId}`;
  const workspace = async () => json<WorkspaceSnapshot>(await request.get('/api/workspace'));
  const settings = async () => json<GitlabSettings>(await request.get(settingsPath));
  const { projects: [project], users: [editor, automationActor] } = await workspace();
  const original = await settings();
  expect(original.baseUrl).toBe('');
  const branchPrefix = `feature/open-review-${suffix}/`;
  const targetBranch = 'main';
  const cases: { issue: Issue; iid: number; sha: string }[] = [];
  let baseUrl = '';
  let createdAt = '';
  let updatedAt = '';
  let closedIid: number | null = null;
  const calls: string[] = [];
  const repoUrl = () => `${baseUrl}/${repositoryPath}`;
  const mrUrl = (iid: number) => `${repoUrl()}/-/merge_requests/${iid}`;
  const mrRead = (iid: number) => `${repoRead}/merge_requests/${iid}`;
  function mergeRequest({ issue, iid, sha }: typeof cases[number]) {
    const closed = iid === closedIid;
    return { id: 7000 + iid, iid, project_id: repositoryId, source_project_id: repositoryId, target_project_id: repositoryId,
      title: `${issue.key} 동기화된 MR`, state: closed ? 'closed' : 'opened', source_branch: branchPrefix + issue.key,
      target_branch: targetBranch, sha, created_at: createdAt, updated_at: updatedAt,
      ...(closed ? { closed_at: updatedAt } : {}), web_url: mrUrl(iid) };
  }
  const mock = createServer((incoming, response) => {
    const path = new URL(incoming.url ?? '/', 'http://fixture.test').pathname;
    calls.push(path);
    response.setHeader('Content-Type', 'application/json');
    if (incoming.method !== 'GET' || incoming.headers['private-token'] !== token) return response.writeHead(401).end('{}');
    if (path === repoRead) return response.end(JSON.stringify({ id: repositoryId, path_with_namespace: repositoryPath, web_url: repoUrl() }));
    if (path === `${repoRead}/merge_requests`) return response.end(JSON.stringify(cases.map(mergeRequest)));
    if (path === `${repoRead}/pipelines`) return response.end('[]');
    const exact = cases.find(value => mrRead(value.iid) === path);
    return exact ? response.end(JSON.stringify(mergeRequest(exact))) : response.writeHead(404).end('{}');
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  baseUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/forge`;
  let rule: AutomationRule | undefined;
  try {
    const connected = await json<GitlabSettings>(await request.patch(settingsPath, { data: {
      expectedVersion: original.version, baseUrl, projectIds: [repositoryId], token, webhookSecret: secret,
    } }));
    for (const [iid, sha] of [[21, 'a'], [22, 'b']] as const) {
      const issue = await json<Issue>(await request.post('/api/issues', {
        data: { projectId: project.id, title: `열린 MR 검토 ${iid} ${suffix}`, status: 'todo' },
      }), 201);
      cases.push({ issue, iid, sha: sha.repeat(40) });
    }
    rule = await json<AutomationRule>(await request.post(rulesPath, { data: {
      projectId: project.id, name: `열린 MR 상태 검토 ${suffix}`, enabled: true, trigger: 'merge_request.opened',
      gitlabProjectIds: [repositoryId], branchPattern: `${branchPrefix}*`, targetBranchPattern: targetBranch,
      issueTypes: [], fromStatuses: ['todo'], toStatusId: 'review', actorId: automationActor.id,
    } }), 201);
    expect(rule.enabled).toBe(true);
    createdAt = new Date().toISOString();
    updatedAt = createdAt;
    const sync = await json<GitlabSyncResult>(await request.post(`${settingsPath}/sync`, { data: { expectedVersion: connected.version } }));
    expect(sync).toMatchObject({ linked: 2, partial: false });
    expect(calls.splice(0).sort()).toEqual([`${repoRead}/merge_requests`, `${repoRead}/pipelines`]);
    updatedAt = new Date().toISOString();
    const synchronized = await workspace();
    await page.setViewportSize({ width: 360, height: 820 });
    await page.addInitScript(actorId => localStorage.setItem('donefac.actor', actorId), editor.id);

    for (const { issue, iid } of cases) {
      const issuePath = `/api/issues/${issue.id}`;
      const historyPath = `${issuePath}/automation-runs`;
      const link = synchronized.gitlabLinks.find(row => row.issueId === issue.id && row.kind === 'merge_request' && row.iid === iid);
      if (!link) throw new Error(`동기화된 MR !${iid} 연결이 없습니다.`);
      expect(link).toMatchObject({ state: 'opened', webUrl: mrUrl(iid), targetBranch });
      expect(link.manualLinkId).toBeUndefined();
      expect(synchronized.issues.find(row => row.id === issue.id)).toEqual(issue);
      expect((await json<IssueAutomationRunPage>(await request.get(historyPath))).items).toEqual([]);

      await page.goto(`/#/${project.id}/issues?issue=${issue.id}`);
      const panel = issueDialog(page);
      const gitlab = panel.getByRole('region', { name: 'GitLab', exact: true });
      const mr = gitlab.getByRole('region', { name: 'MR', exact: true }).getByRole('listitem');
      const title = panel.getByRole('textbox', { name: '제목', exact: true });
      const comment = panel.getByRole('textbox', { name: '댓글 내용', exact: true });
      const draftTitle = `열린 MR 검토 중인 제목 ${iid}`;
      const draftComment = `아직 보내지 않은 검토 댓글 ${iid}`;
      await expect(mr).toHaveAttribute('data-gitlab-state', 'opened');
      // The title saves on its own before the review; the comment stays an unsent draft.
      await title.fill(draftTitle);
      await waitIssueSaved(panel);
      await comment.fill(draftComment);
      const titled = (await workspace()).issues.find(row => row.id === issue.id)!;
      expect(titled).toMatchObject({ title: draftTitle, status: 'todo', version: issue.version + 1 });
      const status = issuePropertyButton(await issueProperties(panel), '상태');
      expect(calls).toEqual([]);

      const reviewPath = `${issuePath}/gitlab-links/${encodeURIComponent(link.id)}/status-review`;
      const reading = page.waitForResponse(response => new URL(response.url()).pathname === reviewPath && response.request().method() === 'POST');
      await mr.getByRole('button', { name: '이 활동으로 상태 검토', exact: true }).click();
      const checked = await json<GitlabIssueRefreshResult>(await reading);
      expect(calls.splice(0)).toEqual([repoRead, mrRead(iid)]);
      expect(checked).toMatchObject({ links: [{ id: link.id, state: 'opened' }], failures: [], skipped: 0 });
      if (checked.statusReview?.kind !== 'suggestion') throw new Error('열린 MR의 상태 변경 제안이 없습니다.');
      const { suggestion } = checked.statusReview;
      expect(suggestion).toMatchObject({ issueId: issue.id, issueVersion: titled.version, fromStatus: 'todo', toStatus: 'review',
        rule: { id: rule.id }, evidence: { trigger: 'merge_request.opened', occurredAt: createdAt, targetBranch, sourceProjectId: repositoryId,
          link: { id: link.id, iid, state: 'opened' } },
      });
      const proposal = gitlab.getByRole('region', { name: 'GitLab 상태 변경 제안', exact: true });
      await expect(proposal).toContainText('Merge Request 열림');
      await expect(proposal).toContainText(`MR !${iid}`);
      await expect(proposal.locator('time')).toHaveAttribute('datetime', createdAt);
      await expect(status).toHaveAccessibleName('상태: 할 일');
      await expect(title).toHaveValue(draftTitle);
      await expect(comment).toHaveValue(draftComment);
      expect((await workspace()).issues.find(row => row.id === issue.id)).toEqual(titled);

      // The MR closes after the review but before the staged status is saved; the server re-reads it on save.
      if (iid === cases[1].iid) {
        closedIid = iid;
        updatedAt = new Date().toISOString();
        expect((await workspace()).gitlabLinks.find(row => row.id === link.id)?.state).toBe('opened');
      }
      // 검토 needs no further fields, so staging the proposal saves it at once.
      const saving = page.waitForResponse(response => new URL(response.url()).pathname === issuePath && response.request().method() === 'PATCH');
      await proposal.getByRole('button', { name: '목표 상태로 편집', exact: true }).click();
      const saved = await saving;
      expect(saved.request().postDataJSON()).toMatchObject({ expectedVersion: titled.version, status: 'review', gitlabStatusSuggestionToken: suggestion.token });
      expect(calls.splice(0)).toEqual([repoRead, mrRead(iid)]);
      if (closedIid === iid) {
        expect(await json(saved, 409)).toMatchObject({ details: { reason: 'gitlab_status_suggestion_stale' } });
        await expect(page.getByRole('status').filter({ hasText: '다시 확인' })).toBeVisible();
        await expect(status).toHaveAccessibleName('상태: 할 일');
        await expect(proposal).toHaveCount(0);
        await expect(title).toHaveValue(draftTitle);
        await expect(comment).toHaveValue(draftComment);
        expect((await workspace()).issues.find(row => row.id === issue.id)).toEqual(titled);
      } else {
        expect(await json<Issue>(saved)).toMatchObject({ id: issue.id, status: 'review', title: draftTitle, version: titled.version + 1 });
        const unsent = panel.getByRole('textbox', { name: '댓글 내용', exact: true });
        await expect(status).toHaveAccessibleName('상태: 검토');
        await expect(unsent).toHaveValue(draftComment);
        const current = await workspace();
        expect(current.activities.filter(activity => activity.resourceId === issue.id).at(-1)?.actorId).toBe(editor.id);
        await unsent.fill('');
      }
      expect((await json<IssueAutomationRunPage>(await request.get(historyPath))).items).toEqual([]);
    }
  } finally {
    try {
      if (rule) await request.delete(`${rulesPath}/${rule.id}?expectedVersion=${rule.version}`);
      for (const { issue } of cases) {
        const removed = await request.delete(`/api/issues/${issue.id}`);
        if (removed.ok()) {
          const { trashEntryId } = await removed.json() as { trashEntryId: string };
          await request.delete(`/api/trash/${trashEntryId}`);
        }
      }
      const current = await settings();
      if (current.baseUrl === baseUrl) await json(await request.patch(settingsPath, { data: {
        expectedVersion: current.version, baseUrl: '', projectIds: [], token: '', webhookSecret: '', signingToken: '',
      } }));
    } finally {
      mock.closeAllConnections();
      await new Promise<void>(resolve => mock.close(() => resolve()));
    }
  }
});

test('360px 닫힌 MR 상태 제안은 저장 전 재개를 감지하고 다시 닫힌 근거로 저장한다', async ({ page, request }) => {
  test.setTimeout(75_000);
  const unique = randomUUID();
  const token = `synthetic-closed-review-${unique}`;
  const secret = `synthetic-closed-review-hook-${unique}`;
  const repositoryId = 42;
  const iid = 31;
  const repositoryPath = 'team/review/reclosed';
  const repoRead = `/forge/api/v4/projects/${repositoryId}`;
  const mrRead = `${repoRead}/merge_requests/${iid}`;
  const branchPrefix = `feature/closed-review-${unique.slice(0, 8)}/`;
  const targetBranch = 'main';
  const createdAt = new Date(Date.now() - 60_000).toISOString();
  const workspace = async () => json<WorkspaceSnapshot>(await request.get('/api/workspace'));
  const settings = async () => json<GitlabSettings>(await request.get(settingsPath));
  const { projects: [project], users: [editor, automationActor] } = await workspace();
  const original = await settings();
  expect(original.baseUrl).toBe('');
  let issue: Issue | undefined;
  let rule: AutomationRule | undefined;
  let baseUrl = '';
  let closedAt: string | null = null;
  let updatedAt = createdAt;
  const advance = () => new Date(Math.max(Date.now(), Date.parse(updatedAt) + 1)).toISOString();
  const calls: { method: string | undefined; path: string }[] = [];
  const repoUrl = () => `${baseUrl}/${repositoryPath}`;
  const mrUrl = () => `${repoUrl()}/-/merge_requests/${iid}`;
  const mock = createServer((incoming, response) => {
    const path = new URL(incoming.url ?? '/', 'http://fixture.test').pathname;
    calls.push({ method: incoming.method, path });
    response.setHeader('Content-Type', 'application/json');
    if (incoming.method !== 'GET' || incoming.headers['private-token'] !== token) return response.writeHead(401).end('{}');
    if (path === repoRead) return response.end(JSON.stringify({ id: repositoryId, path_with_namespace: repositoryPath, web_url: repoUrl() }));
    if (path === `${repoRead}/pipelines`) return response.end('[]');
    if (issue && (path === `${repoRead}/merge_requests` || path === mrRead)) {
      const mr = { id: 7000 + iid, iid, project_id: repositoryId, source_project_id: repositoryId, target_project_id: repositoryId,
        title: `${issue.key} 닫힌 변경 검토`, state: closedAt ? 'closed' : 'opened', source_branch: branchPrefix + issue.key,
        target_branch: targetBranch, sha: 'c'.repeat(40), created_at: createdAt, updated_at: updatedAt,
        closed_at: closedAt, web_url: mrUrl() };
      return response.end(JSON.stringify(path === mrRead ? mr : [mr]));
    }
    return response.writeHead(404).end('{}');
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  baseUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/forge`;
  const exactRead = [{ method: 'GET', path: repoRead }, { method: 'GET', path: mrRead }];
  try {
    const connected = await json<GitlabSettings>(await request.patch(settingsPath, { data: {
      expectedVersion: original.version, baseUrl, projectIds: [repositoryId], token, webhookSecret: secret,
    } }));
    const ticket = await json<Issue>(await request.post('/api/issues', {
      data: { projectId: project.id, title: `닫힌 MR 검토 ${unique.slice(0, 8)}`, status: 'todo' },
    }), 201);
    issue = ticket;
    const issuePath = `/api/issues/${ticket.id}`;
    const historyPath = `${issuePath}/automation-runs`;
    const persisted = async () => (await workspace()).issues.find(row => row.id === ticket.id);
    const activeRule = await json<AutomationRule>(await request.post(rulesPath, { data: {
      projectId: project.id, name: `닫힌 MR 상태 검토 ${unique.slice(0, 8)}`, enabled: true, trigger: 'merge_request.closed',
      gitlabProjectIds: [repositoryId], branchPattern: `${branchPrefix}*`, targetBranchPattern: targetBranch,
      issueTypes: [], fromStatuses: ['todo'], toStatusId: 'review', actorId: automationActor.id,
    } }), 201);
    rule = activeRule;
    const originalClose = advance();
    closedAt = updatedAt = originalClose;
    const sync = await json<GitlabSyncResult>(await request.post(`${settingsPath}/sync`, { data: { expectedVersion: connected.version } }));
    expect(sync).toMatchObject({ linked: 1, partial: false });
    const synchronized = await workspace();
    const link = synchronized.gitlabLinks.find(row => row.issueId === ticket.id && row.kind === 'merge_request' && row.iid === iid);
    if (!link) throw new Error(`동기화된 MR !${iid} 연결이 없습니다.`);
    expect(link).toMatchObject({ state: 'closed', updatedAt: originalClose, webUrl: mrUrl() });
    const linkId = link.id;
    calls.length = 0;

    await page.setViewportSize({ width: 360, height: 820 });
    await page.addInitScript(actorId => localStorage.setItem('donefac.actor', actorId), editor.id);
    const route = `#/${project.id}/issues?issue=${ticket.id}`;
    await page.goto(`/${route}`);
    const panel = issueDialog(page);
    const gitlab = panel.getByRole('region', { name: 'GitLab', exact: true });
    const mr = gitlab.getByRole('region', { name: 'MR', exact: true }).getByRole('listitem');
    const title = panel.getByRole('textbox', { name: '제목', exact: true });
    const comment = panel.getByRole('textbox', { name: '댓글 내용', exact: true });
    const draftTitle = `검토 중인 닫힌 MR ${unique.slice(0, 8)}`;
    const draftComment = '아직 전송하지 않은 MR 검토 댓글';
    const proposal = gitlab.getByRole('region', { name: 'GitLab 상태 변경 제안', exact: true });
    const stage = proposal.getByRole('button', { name: '목표 상태로 편집', exact: true });
    const reviewPath = `${issuePath}/gitlab-links/${encodeURIComponent(linkId)}/status-review`;
    async function review(expectedClosedAt: string) {
      const reading = page.waitForResponse(response => new URL(response.url()).pathname === reviewPath && response.request().method() === 'POST');
      await mr.getByRole('button', { name: '이 활동으로 상태 검토', exact: true }).click();
      const checked = await json<GitlabIssueRefreshResult>(await reading);
      expect(calls.splice(0)).toEqual(exactRead);
      expect(checked).toMatchObject({ links: [{ id: linkId, state: 'closed' }], failures: [], skipped: 0 });
      if (checked.statusReview?.kind !== 'suggestion') throw new Error('닫힌 MR의 상태 변경 제안이 없습니다.');
      const { suggestion } = checked.statusReview;
      expect(suggestion).toMatchObject({ rule: { id: activeRule.id }, fromStatus: 'todo', toStatus: 'review',
        evidence: { trigger: 'merge_request.closed', occurredAt: expectedClosedAt, targetBranch, link: { id: linkId, iid, state: 'closed' } },
      });
      await expect(proposal).toContainText('Merge Request 닫힘');
      await expect(proposal.locator('time')).toHaveAttribute('datetime', expectedClosedAt);
      return suggestion.token;
    }
    // 검토 needs no further fields, so staging the proposal saves it at once.
    async function save(suggestionToken: string) {
      const saving = page.waitForResponse(response => new URL(response.url()).pathname === issuePath && response.request().method() === 'PATCH');
      await stage.click();
      const saved = await saving;
      expect(saved.request().postDataJSON()).toMatchObject({ expectedVersion: titled.version, status: 'review', gitlabStatusSuggestionToken: suggestionToken });
      expect(calls.splice(0)).toEqual(exactRead);
      return saved;
    }

    await expect(mr).toHaveAttribute('data-gitlab-state', 'closed');
    // The title saves on its own before the review; the comment stays an unsent draft.
    await title.fill(draftTitle);
    await waitIssueSaved(panel);
    await comment.fill(draftComment);
    const titled = (await persisted())!;
    expect(titled).toMatchObject({ title: draftTitle, status: 'todo', version: ticket.version + 1 });
    const status = issuePropertyButton(await issueProperties(panel), '상태');
    expect(calls).toEqual([]);
    const staleToken = await review(originalClose);
    await expect(status).toHaveAccessibleName('상태: 할 일');
    // The MR reopens after the review but before the proposal is staged and saved.
    closedAt = null;
    updatedAt = advance();
    expect((await workspace()).gitlabLinks.find(row => row.id === linkId)?.state).toBe('closed');

    expect(await json(await save(staleToken), 409)).toMatchObject({ details: { reason: 'gitlab_status_suggestion_stale' } });
    await expect(page.getByRole('status').filter({ hasText: '다시 확인' })).toBeVisible();
    await expect(status).toHaveAccessibleName('상태: 할 일');
    await expect(proposal).toHaveCount(0);
    await expect(title).toHaveValue(draftTitle);
    await expect(comment).toHaveValue(draftComment);
    await expect(page).toHaveURL(url => url.hash === route);
    expect(await persisted()).toEqual(titled);

    const reclosedAt = advance();
    closedAt = updatedAt = reclosedAt;
    const freshToken = await review(reclosedAt);
    expect(freshToken).not.toBe(staleToken);
    const saved = await json<Issue>(await save(freshToken));
    expect(saved).toMatchObject({ id: ticket.id, status: 'review', title: draftTitle, version: titled.version + 1 });
    await expect(status).toHaveAccessibleName('상태: 검토');
    const unsent = comment;
    await expect(unsent).toHaveValue(draftComment);
    const current = await workspace();
    expect(current.issues.find(row => row.id === ticket.id)).toEqual(saved);
    expect(current.activities.filter(activity => activity.resourceId === ticket.id).at(-1)?.actorId).toBe(editor.id);
    expect((await json<IssueAutomationRunPage>(await request.get(historyPath))).items).toEqual([]);
    await unsent.fill('');
  } finally {
    try {
      if (rule) await request.delete(`${rulesPath}/${rule.id}?expectedVersion=${rule.version}`);
      if (issue) {
        const removed = await request.delete(`/api/issues/${issue.id}`);
        if (removed.ok()) {
          const { trashEntryId } = await removed.json() as { trashEntryId: string };
          await request.delete(`/api/trash/${trashEntryId}`);
        }
      }
      const current = await settings();
      if (current.baseUrl === baseUrl) await json(await request.patch(settingsPath, { data: {
        expectedVersion: current.version, baseUrl: '', projectIds: [], token: '', webhookSecret: '', signingToken: '',
      } }));
    } finally {
      mock.closeAllConnections();
      await new Promise<void>(resolve => mock.close(() => resolve()));
    }
  }
});

test('360px 브랜치만 연결한 티켓에서 HEAD를 확인하고 조회 실패 시 저장한 상태와 초안을 유지한다', async ({ page, request }) => {
  test.setTimeout(75_000);
  const unique = randomUUID();
  const token = `synthetic-branch-refresh-read-${unique}`;
  const secret = `synthetic-branch-refresh-webhook-${unique}`;
  const upstreamError = `upstream-branch-only-error-${unique}`;
  const repositoryId = 42;
  const repositoryPath = 'team/review/branch-status';
  const projectPath = `/forge/api/v4/projects/${repositoryId}`;
  const originalSha = 'a'.repeat(40), updatedSha = 'b'.repeat(40);
  const workspace = async () => json<WorkspaceSnapshot>(await request.get('/api/workspace'));
  const settings = async () => json<GitlabSettings>(await request.get(settingsPath));
  const { projects: [project] } = await workspace();
  const original = await settings();
  expect(original.baseUrl).toBe('');
  const issue = await json<Issue>(await request.post('/api/issues', {
    data: { projectId: project.id, title: `브랜치 상태 확인 ${unique.slice(0, 8)}` },
  }), 201);
  const branch = `feature/${issue.key}`;
  const branchPath = `${projectPath}/repository/branches/${encodeURIComponent(branch)}`;
  const refreshPath = `/api/issues/${issue.id}/gitlab-links/refresh`;
  const calls: { path: string; method?: string; token?: string | string[] }[] = [];
  let baseUrl = '';
  let unavailable = false;
  let releaseRead = () => {};
  let heldRead: Promise<void> | undefined;
  const repoUrl = () => `${baseUrl}/${repositoryPath}`;
  const branchUrl = () => `${repoUrl()}/-/tree/${encodeURIComponent(branch)}`;
  const mock = createServer((incoming, response) => {
    const path = new URL(incoming.url ?? '/', 'http://fixture.test').pathname;
    calls.push({ path, method: incoming.method, token: incoming.headers['private-token'] });
    response.setHeader('Content-Type', 'application/json');
    if (path === projectPath) {
      response.end(JSON.stringify({ id: repositoryId, path_with_namespace: repositoryPath, web_url: repoUrl() }));
    } else if (path === branchPath && !unavailable) {
      const body = JSON.stringify({ name: branch, web_url: branchUrl(), commit: { id: updatedSha, committed_date: '2020-02-01T00:00:00Z' } });
      if (heldRead) void heldRead.then(() => response.end(body));
      else response.end(body);
    } else {
      response.writeHead(404).end(JSON.stringify({ message: `${upstreamError} ${token}` }));
    }
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  baseUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/forge`;

  try {
    await json(await request.patch(settingsPath, { data: {
      expectedVersion: original.version, baseUrl, projectIds: [repositoryId], token, webhookSecret: secret,
    } }));
    const push = async (before: string, after: string) => json<{ linked: number }>(await request.post(`${settingsPath}/webhook`, {
      headers: { 'X-Gitlab-Token': secret, 'X-Gitlab-Event': 'Push Hook', 'webhook-id': randomUUID() },
      data: { object_kind: 'push', project_id: repositoryId, ref: `refs/heads/${branch}`,
        before, after, checkout_sha: after, commits: [], total_commits_count: 0,
        project: { id: repositoryId, web_url: repoUrl(), path_with_namespace: repositoryPath } },
    }));
    expect((await push('0'.repeat(40), originalSha)).linked).toBe(1);
    const initialLinks = (await workspace()).gitlabLinks.filter(link => link.issueId === issue.id);
    expect(initialLinks).toMatchObject([{ kind: 'branch', state: 'active', sourceBranch: branch, sourceSha: originalSha }]);
    const [initial] = initialLinks;

    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`/#/${project.id}/issues?issue=${issue.id}`);
    const panel = issueDialog(page);
    const gitlab = panel.getByRole('region', { name: 'GitLab', exact: true });
    const branchRow = gitlab.getByRole('region', { name: '브랜치', exact: true }).getByRole('listitem');
    const statusCheck = gitlab.getByRole('button', { name: 'GitLab에서 상태 확인', exact: true });
    const title = panel.getByRole('textbox', { name: '제목', exact: true });
    const comment = panel.getByRole('textbox', { name: '댓글 내용', exact: true });
    await expect(branchRow.locator('code')).toHaveAttribute('title', originalSha);
    await expect(statusCheck).toBeEnabled();
    // The title saves on its own now; the comment stays an unsent draft through the checks.
    await title.fill('저장한 브랜치 확인 제목');
    await waitIssueSaved(panel);
    await comment.fill('아직 저장하지 않은 브랜치 확인 댓글');
    const titled = (await workspace()).issues.find(item => item.id === issue.id)!;
    expect(titled).toMatchObject({ title: '저장한 브랜치 확인 제목', version: issue.version + 1 });
    expect(calls).toEqual([]);

    const nextCheck = () => page.waitForResponse(response => new URL(response.url()).pathname === refreshPath && response.request().method() === 'POST');
    const checking = nextCheck();
    await statusCheck.press('Enter');
    const result = await json<GitlabIssueRefreshResult>(await checking);
    expect(result).toMatchObject({ links: [{ id: initial.id, state: 'active', sourceSha: updatedSha, branchObservationSource: 'read' }], failures: [], skipped: 0 });
    await expect(branchRow.locator('code')).toHaveAttribute('title', updatedSha);
    await expect(branchRow).toContainText('GitLab에서 확인한 HEAD');
    await expect(gitlab.getByRole('status').filter({ hasText: 'GitLab 활동' })).toContainText('1건의 상태를 확인했습니다.');
    await expect(statusCheck).toBeFocused();

    unavailable = true;
    const retrying = nextCheck();
    await statusCheck.click();
    const failed = await json<GitlabIssueRefreshResult>(await retrying);
    expect(failed).toMatchObject({ links: [], failures: [{ linkId: initial.id }], skipped: 0 });
    expect(JSON.stringify(failed)).not.toContain(upstreamError);
    expect(JSON.stringify(failed)).not.toContain(token);
    const failures = gitlab.getByRole('list', { name: '확인하지 못한 활동', exact: true });
    await expect(failures.getByText(`브랜치 ${branch}`, { exact: true })).toBeVisible();
    await expect(failures).toContainText('기존 브랜치 상태를 유지합니다.');
    await expect(branchRow).toHaveAttribute('data-gitlab-state', 'active');
    await expect(branchRow.getByRole('link')).toHaveAttribute('href', `${branchUrl()}?ref_type=heads`);
    await expect(branchRow.locator('code')).toHaveAttribute('title', updatedSha);
    await expect(title).toHaveValue('저장한 브랜치 확인 제목');
    await expect(comment).toHaveValue('아직 저장하지 않은 브랜치 확인 댓글');

    const saved = await workspace();
    expect(saved.gitlabLinks.find(link => link.id === initial.id)).toEqual(result.links[0]);

    unavailable = false;
    heldRead = new Promise(resolve => { releaseRead = resolve; });
    const deferred = nextCheck();
    await statusCheck.click();
    await expect.poll(() => calls.filter(call => call.path === branchPath).length).toBe(3);
    const pushedSha = 'c'.repeat(40);
    expect((await push(updatedSha, pushedSha)).linked).toBe(1);
    releaseRead();
    const raced = await json<GitlabIssueRefreshResult>(await deferred);
    expect(raced).toMatchObject({ links: [], failures: [{ linkId: initial.id }], skipped: 0 });
    await expect(failures).toContainText('브랜치 상태가 변경되었습니다.');
    await expect(branchRow.locator('code')).toHaveAttribute('title', pushedSha);
    await expect(title).toHaveValue('저장한 브랜치 확인 제목');
    await expect(comment).toHaveValue('아직 저장하지 않은 브랜치 확인 댓글');
    expect((await workspace()).issues.find(item => item.id === issue.id)).toEqual(titled);
    expect(calls.map(call => call.path)).toEqual(Array.from({ length: 3 }, () => [projectPath, branchPath]).flat());
    expect(calls.every(call => call.method === 'GET' && call.token === token)).toBe(true);
  } finally {
    releaseRead();
    try {
      const deleted = await request.delete(`/api/issues/${issue.id}`);
      if (deleted.ok()) {
        const { trashEntryId } = await deleted.json() as { trashEntryId: string };
        await request.delete(`/api/trash/${trashEntryId}`);
      }
      const current = await settings();
      if (current.baseUrl === baseUrl) await json(await request.patch(settingsPath, { data: {
        expectedVersion: current.version, baseUrl: '', projectIds: [], token: '', webhookSecret: '', signingToken: '',
      } }));
    } finally {
      mock.closeAllConnections();
      await new Promise<void>(resolve => mock.close(() => resolve()));
    }
  }
});
