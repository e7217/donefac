import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type APIResponse, type Locator, type Response } from '@playwright/test';
import type { IssueProjectMoveInput, IssueProjectMovePreview, IssueProjectMoveResult } from '../../shared/issue-project-move';
import type { GitlabIssueRefreshResult, GitlabLink, GitlabSettings, Issue, Project, WorkspaceSnapshot } from '../../shared/types';
import { issueSaveStatus, openActivityTab } from './issue-detail-helpers';

const settingsPath = '/api/integrations/gitlab';
const repositoryId = 42;
const projectRead = `/gitlab/api/v4/projects/${repositoryId}`;
const oldestPipelineId = 1003;
const linkedMrIid = 72;
const pipelineRead = `${projectRead}/pipelines/${oldestPipelineId}`;
const mergeRequestRead = `${projectRead}/merge_requests/${linkedMrIid}`;
const button = (parent: Locator, name: string) => parent.getByRole('button', { name, exact: true });
const openActivity = (row: Locator) => button(row, '티켓에서 이 활동 보기');
const gitlabRegion = (panel: Locator) => panel.getByRole('region', { name: 'GitLab', exact: true });
const selectedActivity = (panel: Locator) => gitlabRegion(panel).locator('[data-gitlab-selected]');

async function json<T>(response: APIResponse | Response, status = 200): Promise<T> {
  const body = await response.text();
  expect(response.status(), body).toBe(status);
  return JSON.parse(body) as T;
}

test('360px 개발 활동에서 최신 실패 연결만 골라 티켓을 검토하고 같은 목록으로 돌아온다', async ({ page, request }) => {
  test.setTimeout(90_000);
  const suffix = randomUUID().slice(0, 8);
  const refMarker = `ci-triage-${suffix}`;
  const repoName = `review-repository-${suffix}`;
  const secret = `synthetic-development-${randomUUID()}`;
  const token = `synthetic-development-read-${randomUUID()}`;
  const at = Date.now() - 90_000;
  const timestamp = (index: number) => new Date(at + index * 1000).toISOString();
  const remoteCalls: { method?: string; path: string; credential?: string | string[] }[] = [];
  let projectUrl = '';
  let oldestPipelineRef = '';
  const remote = createServer((incoming, response) => {
    const path = new URL(incoming.url ?? '/', 'http://fixture.test').pathname;
    remoteCalls.push({ method: incoming.method, path, credential: incoming.headers['private-token'] });
    response.setHeader('Content-Type', 'application/json');
    if (path === projectRead) response.end(JSON.stringify({ id: repositoryId, path_with_namespace: `team/${repoName}`, web_url: projectUrl }));
    else if (path === pipelineRead) response.end(JSON.stringify({
      id: oldestPipelineId, project_id: repositoryId, ref: oldestPipelineRef, status: 'failed', source: 'push', tag: false,
      sha: 'a'.repeat(40), updated_at: timestamp(3), finished_at: timestamp(3), web_url: `${projectUrl}/-/pipelines/${oldestPipelineId}`,
    }));
    else if (path === mergeRequestRead) response.end(JSON.stringify({
      id: 1102, iid: linkedMrIid, project_id: repositoryId, target_project_id: repositoryId, title: '수동으로 연결한 다른 MR',
      state: 'opened', detailed_merge_status: 'mergeable', source_branch: 'feature/manual-attachment', sha: 'b'.repeat(40),
      updated_at: timestamp(34), web_url: `${projectUrl}/-/merge_requests/${linkedMrIid}`,
    }));
    else response.writeHead(503).end('{}');
  });
  remote.listen(0, '127.0.0.1');
  await once(remote, 'listening');
  const baseUrl = `http://127.0.0.1:${(remote.address() as AddressInfo).port}/gitlab`;
  projectUrl = `${baseUrl}/team/${repoName}`;
  const snapshot = () => request.get('/api/workspace').then(response => json<WorkspaceSnapshot>(response));
  const settings = () => request.get(settingsPath).then(response => json<GitlabSettings>(response));
  const issueIds = new Set<string>();
  async function createIssue(project: Project, label: string, membership: Partial<Pick<Issue, 'assigneeId' | 'collaboratorIds' | 'reporterId'>> = {}) {
    const issue = await json<Issue>(await request.post('/api/issues', { data: {
      projectId: project.id, title: `개발 활동 ${label} ${suffix}`, ...membership,
    } }), 201);
    issueIds.add(issue.id);
    return issue;
  }
  const ref = (issue: Issue, group: string) => `feature/${issue.key}/${refMarker}-${group}`;
  const send = async (kind: 'pipeline' | 'merge_request', attributes: object) => {
    const result = await json<{ duplicate: boolean; linked: number }>(await request.post(`${settingsPath}/webhook`, {
      headers: { 'X-Gitlab-Event': kind === 'pipeline' ? 'Pipeline Hook' : 'Merge Request Hook',
        'X-Gitlab-Token': secret, 'webhook-id': randomUUID() },
      data: { object_kind: kind, project: { id: repositoryId, web_url: projectUrl }, object_attributes: attributes },
    }));
    expect(result).toMatchObject({ duplicate: false, linked: 1 });
  };
  const pipeline = (id: number, branch: string, status: string, index: number) => send('pipeline', {
    id, ref: branch, status, source: 'push', tag: false, sha: 'a'.repeat(40), updated_at: timestamp(index),
  });

  try {
    const { projects: [project, previousProject], users: [member, anotherMember] } = await snapshot();
    const originalSettings = await settings();
    expect(originalSettings.baseUrl).toBe('');
    const configured = await json<GitlabSettings>(await request.patch(settingsPath, { data: {
      expectedVersion: originalSettings.version, baseUrl, projectIds: [repositoryId], token, webhookSecret: secret,
    } }));
    const first = await createIssue(project, '여러 브랜치 확인', { assigneeId: member.id });
    const firstLinksPath = `/api/issues/${encodeURIComponent(first.id)}/gitlab-links`;
    oldestPipelineRef = ref(first, 'first-3');
    const former = await createIssue(previousProject, '이동한 업무', { assigneeId: anotherMember.id, collaboratorIds: [member.id] });
    const last = await createIssue(project, '다음 업무', { assigneeId: member.id });
    const recovered = await createIssue(project, '복구된 업무', { assigneeId: anotherMember.id, reporterId: member.id });
    const movePath = `/api/issues/${former.id}/project-move`;
    const move: IssueProjectMoveInput = { expectedVersion: former.version, projectId: project.id, includeConnected: false, mappings: [] };
    const preview = await json<IssueProjectMovePreview>(await request.post(`${movePath}/preview`, { data: move }));
    expect(preview.token, JSON.stringify(preview.blockers)).toBeTruthy();
    const { issues: [moved] } = await json<IssueProjectMoveResult>(await request.post(`${movePath}/apply`, { data: { ...move, token: preview.token } }));
    expect(moved.key).not.toBe(former.key);

    await pipeline(1001, ref(last, 'last'), 'failed', 1);
    await pipeline(1002, ref(moved, 'moved'), 'failed', 2);
    for (let index = 3; index <= 15; index++) await pipeline(1000 + index, ref(first, `first-${index}`), 'failed', index);
    await pipeline(1092, ref(recovered, 'replaced'), 'success', 30);
    await pipeline(1091, ref(recovered, 'replaced'), 'failed', 31);
    await pipeline(1093, ref(first, 'manual'), 'manual', 32);
    await pipeline(1094, ref(recovered, 'reported-only'), 'failed', 32);
    await send('merge_request', {
      id: 1101, iid: 71, title: `${first.key} 합성 검토`, state: 'opened', action: 'open',
      target_project_id: repositoryId, source_branch: ref(first, 'mr'), detailed_merge_status: 'not_approved',
      url: `${projectUrl}/-/merge_requests/71`, updated_at: timestamp(33),
    });
    const manualMr = await json<GitlabLink>(await request.post(firstLinksPath, { data: {
      repositoryId, url: `${projectUrl}/-/merge_requests/${linkedMrIid}`, expectedSettingsVersion: configured.version,
    } }), 201);
    expect(manualMr.manualLinkId).toBeTruthy();
    expect(remoteCalls.splice(0)).toEqual([projectRead, mergeRequestRead].map(path => ({ method: 'GET', path, credential: token })));
    const before = await snapshot();
    expect(before.issueAliases?.[moved.id]).toContainEqual({ key: former.key, source: 'move' });
    expect(before.gitlabLinks.filter(link => link.issueId === recovered.id).map(link => [link.iid, link.state]).sort())
      .toEqual([[1091, 'failed'], [1092, 'success'], [1094, 'failed']]);
    const blockedMr = before.gitlabLinks.find(link => link.kind === 'merge_request' && link.issueId === first.id && link.iid === 71)!;
    expect(blockedMr.mergeReadiness?.state).toBe('approval_required');
    const oldestPipeline = before.gitlabLinks.find(link => link.kind === 'pipeline' && link.issueId === first.id && link.iid === oldestPipelineId)!;
    const manualPipeline = before.gitlabLinks.find(link => link.kind === 'pipeline' && link.issueId === first.id && link.iid === 1093)!;

    const prompts: string[] = [];
    const activityRequests: string[] = [];
    let acceptDiscard = false;
    page.on('dialog', dialog => { prompts.push(dialog.message()); void (acceptDiscard ? dialog.accept() : dialog.dismiss()); });
    const rejectedTitleSaves: string[] = [];
    page.on('request', sent => {
      const url = new URL(sent.url());
      // The title save that this test turns down is counted on its own.
      if (sent.method() === 'PATCH' && url.pathname === `/api/issues/${first.id}`) { rejectedTitleSaves.push(sent.postData() ?? ''); return; }
      if (url.origin === new URL(baseUrl).origin || url.pathname.startsWith('/api/') &&
          (!['GET', 'HEAD'].includes(sent.method()) || /^\/api\/issues\/[^/]+\/gitlab-links\//u.test(url.pathname))) {
        activityRequests.push(`${sent.method()} ${url.pathname}`);
      }
    });
    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`/#/${project.id}/development`);
    const feed = page.getByRole('region', { name: '연결된 개발 활동', exact: true });
    const scope = feed.getByRole('combobox', { name: '개발 활동 범위', exact: true });
    const activityMember = feed.getByRole('combobox', { name: 'GitLab 활동 팀원', exact: true });
    const query = feed.getByRole('searchbox', { name: '개발 활동 검색', exact: true });
    const pipelineGroup = feed.getByRole('region', { name: '파이프라인', exact: true });
    const rows = pipelineGroup.locator('.gitlab-activity-row');
    const row = (iid: number) => rows.filter({ has: page.getByText(`#${iid}`, { exact: true }) });
    const pages = pipelineGroup.getByRole('navigation', { name: '파이프라인 페이지 이동', exact: true });
    const draft = page.getByLabel('읽기 API 토큰', { exact: true });
    const firstPanel = page.getByRole('dialog', { name: first.title, exact: true });
    const closeFirstPanel = button(firstPanel, '업무 상세 닫기');
    const search = async (value: string) => { await query.fill(value); await query.press('Enter'); };
    const feedRow = (link: GitlabLink) => feed.locator(`[data-gitlab-link-id=${JSON.stringify(link.id)}]`);
    const expectSelected = async (panel: Locator, link: GitlabLink) => {
      const selected = selectedActivity(panel);
      await expect(selected).toHaveAttribute('data-gitlab-link-id', link.id);
      await expect(selected.getByText('선택한 GitLab 활동', { exact: true })).toBeVisible();
      await expect(selected).toBeFocused();
    };

    await page.getByRole('button', { name: '연결 설정으로 이동', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'GitLab 연결', exact: true })).toBeFocused();
    await expect(draft).toBeEnabled();
    await expect(scope).toHaveValue('all');
    await expect(row(1091)).toBeVisible();
    await expect(row(1094)).toBeVisible();
    await activityMember.selectOption(member.id);
    await expect(row(1094)).toHaveCount(0);
    await draft.fill('저장하지 않은 연결 초안');
    await search(repoName);
    await scope.selectOption('manual_pipelines');
    await expect(rows).toHaveCount(1);
    await expect(row(1093)).toBeVisible();
    const manualOpener = openActivity(feedRow(manualPipeline));
    await manualOpener.press('Enter');
    await expectSelected(firstPanel, manualPipeline);
    await closeFirstPanel.click();
    await expect(manualOpener).toBeFocused();
    await scope.selectOption('blocked_merge_requests');
    await expect(feed.locator('.gitlab-activity-row')).toHaveCount(1);
    await expect(feed.getByText('승인 대기', { exact: true })).toBeVisible();
    const blockedOpener = openActivity(feedRow(blockedMr));
    await blockedOpener.click();
    await expectSelected(firstPanel, blockedMr);
    await closeFirstPanel.click();
    await expect(blockedOpener).toBeFocused();
    await scope.selectOption('failed_pipelines');
    await search(former.key.toLowerCase());
    await expect(rows).toHaveCount(1);
    await expect(button(row(1002), moved.key)).toBeVisible();
    await search(last.key);
    await expect(rows).toHaveCount(1);
    await expect(row(1001)).toBeVisible();
    await search(refMarker);
    await expect(rows).toHaveCount(12);
    await expect(row(1014)).toBeVisible();
    await expect(row(1091)).toHaveCount(0);
    await expect(row(1092)).toHaveCount(0);
    await button(pages, '다음').click();
    await expect(rows).toHaveCount(3);
    await expect(row(1002)).toBeVisible();
    await expect(row(1001)).toBeVisible();
    await expect(draft).toHaveValue('저장하지 않은 연결 초안');
    const feedHash = new URL(page.url()).hash;
    const params = new URLSearchParams(feedHash.split('?')[1]);
    expect(params.get('activityScope')).toBe('failed_pipelines');
    expect(params.get('activityQ')).toBe(refMarker);
    expect(params.get('activityMember')).toBe(member.id);
    expect(params.get('activityPipelinePage')).toBe('2');
    await activityMember.selectOption(anotherMember.id);
    await expect(activityMember).toHaveValue(anotherMember.id);
    await expect(scope).toHaveValue('failed_pipelines');
    await expect(query).toHaveValue(refMarker);
    await expect(rows).toHaveCount(2);
    await expect(row(1094)).toBeVisible();
    await expect(row(1002)).toBeVisible();
    await expect(row(1001)).toHaveCount(0);
    await expect(page).toHaveURL(url => {
      const selected = new URLSearchParams(url.hash.split('?')[1]);
      return selected.get('activityMember') === anotherMember.id && !selected.has('activityPipelinePage');
    });
    await page.goBack();
    await expect(page).toHaveURL(url => url.hash === feedHash);
    await expect(activityMember).toHaveValue(member.id);
    await expect(rows).toHaveCount(3);
    await expect(draft).toHaveValue('저장하지 않은 연결 초안');
    await draft.fill('');
    await page.reload();
    await expect(page).toHaveURL(url => url.hash === feedHash);
    await expect(scope).toHaveValue('failed_pipelines');
    await expect(activityMember).toHaveValue(member.id);
    await expect(query).toHaveValue(refMarker);
    await expect(row(1002)).toBeVisible();
    await expect(rows).toHaveCount(3);
    await expect(draft).toBeEnabled();
    await draft.fill('티켓 검토 중 보존할 연결 초안');

    const opener = button(row(1002), moved.key);
    await opener.click();
    const movedPanel = page.getByRole('dialog', { name: moved.title, exact: true });
    const review = (panel: Locator) => panel.getByRole('navigation', { name: '업무 검토 순서', exact: true });
    await expect(review(movedPanel).getByRole('status')).toHaveText('3개 중 2번째');
    await expect(selectedActivity(movedPanel)).toHaveCount(0);
    await expect(button(movedPanel, '이전 업무')).toHaveAttribute('title', first.key);
    await expect(button(movedPanel, '다음 업무')).toHaveAttribute('title', last.key);
    await button(movedPanel, '다음 업무').click();
    const lastPanel = page.getByRole('dialog', { name: last.title, exact: true });
    await expect(review(lastPanel).getByRole('status')).toHaveText('3개 중 3번째');
    await expect(button(lastPanel, '다음 업무')).toBeDisabled();
    await page.goBack();
    await expect(lastPanel).toHaveCount(0);
    await expect(page).toHaveURL(url => url.hash === feedHash);
    await expect(opener).toBeFocused();
    await expect(query).toHaveValue(refMarker);
    await expect(scope).toHaveValue('failed_pipelines');
    await expect(activityMember).toHaveValue(member.id);
    await expect(rows).toHaveCount(3);
    await expect(draft).toHaveValue('티켓 검토 중 보존할 연결 초안');

    const oldestOpener = openActivity(feedRow(oldestPipeline));
    await expect(oldestOpener).toBeVisible();
    await button(feedRow(oldestPipeline), first.key).click();
    await expect(firstPanel).toBeVisible();
    await expect(selectedActivity(firstPanel)).toHaveCount(0);
    await expect(gitlabRegion(firstPanel).getByText(`#${oldestPipelineId}`, { exact: true })).toHaveCount(0);
    await closeFirstPanel.click();
    await expect(button(feedRow(oldestPipeline), first.key)).toBeFocused();

    await draft.fill('');
    await oldestOpener.click();
    await expectSelected(firstPanel, oldestPipeline);
    const exactActivityHash = new URL(page.url()).hash;
    await page.reload();
    await expect(page).toHaveURL(url => url.hash === exactActivityHash);
    await expectSelected(firstPanel, oldestPipeline);
    await expect(review(firstPanel).getByRole('status')).toHaveText('3개 중 1번째');
    await page.goBack();
    await expect(firstPanel).toHaveCount(0);
    await expect(page).toHaveURL(url => url.hash === feedHash);
    await expect(oldestOpener).toBeFocused();
    await page.goForward();
    await expect(page).toHaveURL(url => url.hash === exactActivityHash);
    await expectSelected(firstPanel, oldestPipeline);

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await button(selectedActivity(firstPanel), '티켓 활동 링크 복사').click();
    const permalink = new URL(`#/${project.id}/issues?${new URLSearchParams({ issue: first.id, gitlabActivity: oldestPipeline.id })}`, page.url());
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(permalink.href);
    await page.evaluate(hash => { location.hash = hash; }, permalink.hash);
    await expect(page).toHaveURL(permalink.href);
    await expect(review(firstPanel)).toHaveCount(0);
    await expectSelected(firstPanel, oldestPipeline);
    await page.goBack();
    await expect(page).toHaveURL(url => url.hash === exactActivityHash);
    await expect(review(firstPanel).getByRole('status')).toHaveText('3개 중 1번째');
    await expectSelected(firstPanel, oldestPipeline);

    await openActivityTab(firstPanel, '작업 시간');
    await page.goForward();
    await expect(page).toHaveURL(permalink.href);
    await expectSelected(firstPanel, oldestPipeline);
    await page.goBack();
    await expect(page).toHaveURL(url => url.hash === exactActivityHash);

    await closeFirstPanel.click();
    await expect(firstPanel).toHaveCount(0);
    await expect(oldestOpener).toBeFocused();
    await draft.fill('티켓 검토 중 보존할 연결 초안');

    await oldestOpener.click();
    await expectSelected(firstPanel, oldestPipeline);
    const pipelinePages = gitlabRegion(firstPanel).getByRole('navigation', { name: '파이프라인 페이지 이동', exact: true });
    await expect(pipelinePages.getByRole('status')).toHaveText('2 / 2 페이지');
    await expect(review(firstPanel).getByRole('status')).toHaveText('3개 중 1번째');
    expect(activityRequests).toEqual([]);
    expect(remoteCalls).toEqual([]);

    const exactReviewPath = `${firstLinksPath}/${encodeURIComponent(oldestPipeline.id)}/status-review`;
    const receiving = page.waitForResponse(response => new URL(response.url()).pathname === exactReviewPath);
    await button(selectedActivity(firstPanel), '이 활동으로 상태 검토').click();
    const reviewed = await receiving;
    expect(reviewed.request().method()).toBe('POST');
    expect(reviewed.request().postDataJSON()).toEqual({});
    expect(reviewed.headers()['cache-control']).toBe('no-store');
    const result = await json<GitlabIssueRefreshResult>(reviewed);
    expect(result).toMatchObject({ links: [expect.objectContaining({ id: oldestPipeline.id, state: 'failed' })], failures: [], skipped: 0 });
    await expect(gitlabRegion(firstPanel).getByText('이 활동으로 제안할 상태 변경이 없습니다.', { exact: true })).toBeVisible();
    await expect(selectedActivity(firstPanel)).toHaveAttribute('data-gitlab-link-id', oldestPipeline.id);
    expect(activityRequests).toEqual([`POST ${exactReviewPath}`]);
    expect(remoteCalls).toEqual([projectRead, pipelineRead].map(path => ({ method: 'GET', path, credential: token })));

    await button(firstPanel, '다음 업무').click();
    await expect(review(movedPanel).getByRole('status')).toHaveText('3개 중 2번째');
    await expect(selectedActivity(movedPanel)).toHaveCount(0);
    await button(movedPanel, '이전 업무').click();
    await expect(review(firstPanel).getByRole('status')).toHaveText('3개 중 1번째');
    await expect(selectedActivity(firstPanel)).toHaveCount(0);
    await page.goBack();
    await expect(firstPanel).toHaveCount(0);
    await expect(page).toHaveURL(url => url.hash === feedHash);
    await expect(oldestOpener).toBeFocused();
    await expect(query).toHaveValue(refMarker);
    await expect(scope).toHaveValue('failed_pipelines');
    await expect(activityMember).toHaveValue(member.id);
    await expect(draft).toHaveValue('티켓 검토 중 보존할 연결 초안');

    const exactRefreshPath = `${firstLinksPath}/${encodeURIComponent(oldestPipeline.id)}/refresh`;
    const refreshing = page.waitForResponse(response => new URL(response.url()).pathname === exactRefreshPath);
    await button(feedRow(oldestPipeline), '이 GitLab 활동 상태 확인').click();
    const refreshed = await refreshing;
    expect(refreshed.request().method()).toBe('POST');
    expect(await json<GitlabIssueRefreshResult>(refreshed)).toEqual(result);
    await expect(page).toHaveURL(url => url.hash === feedHash);
    await expect(activityMember).toHaveValue(member.id);
    await expect(row(1002)).toBeVisible();

    await scope.selectOption('all');
    await search(`!${linkedMrIid}`);
    const removedOpener = openActivity(feedRow(manualMr));
    await expect(removedOpener).toBeVisible();
    const removedFeedHash = new URL(page.url()).hash;
    await removedOpener.click();
    await expectSelected(firstPanel, manualMr);
    const title = firstPanel.getByRole('textbox', { name: '제목', exact: true });
    const comment = firstPanel.getByRole('textbox', { name: '댓글 내용', exact: true });
    // Titles save on their own now; this one is turned down, so it stays unsaved and closing asks about it.
    await page.route(url => url.pathname === `/api/issues/${first.id}`, route => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 422, json: { error: '합성 제목 저장 거부' } }) : route.continue());
    await title.fill('저장하지 않은 티켓 제목');
    await expect(issueSaveStatus(firstPanel)).toHaveText(/^저장하지 못했습니다/);
    await comment.fill('전송하지 않은 티켓 댓글');
    await json(await request.delete(`${firstLinksPath}/${encodeURIComponent(manualMr.id)}?${new URLSearchParams({
      expectedManualLinkId: manualMr.manualLinkId!,
    })}`));
    await button(gitlabRegion(firstPanel), 'GitLab 활동 새로고침').click();
    const stale = gitlabRegion(firstPanel).getByText('선택한 GitLab 활동을 이 티켓에서 찾을 수 없습니다.', { exact: true });
    await expect(stale).toHaveAttribute('role', 'status');
    await expect(selectedActivity(firstPanel)).toHaveCount(0);
    await expect(gitlabRegion(firstPanel).getByText('!71', { exact: true })).toBeVisible();
    await expect(title).toHaveValue('저장하지 않은 티켓 제목');
    await expect(comment).toHaveValue('전송하지 않은 티켓 댓글');

    await closeFirstPanel.click();
    await expect(firstPanel).toBeVisible();
    await expect(stale).toBeVisible();
    // Leaving tries the rejected title once more, so the question names the title save either way.
    expect(prompts).toEqual([expect.stringMatching(/제목·본문/u)]);
    acceptDiscard = true;
    await closeFirstPanel.click();
    await expect(firstPanel).toHaveCount(0);
    await expect(removedOpener).toHaveCount(0);
    await expect(feed.getByRole('heading', { name: /^연결된 개발 활동/u })).toBeFocused();
    await expect(page).toHaveURL(url => url.hash === removedFeedHash);
    await expect(query).toHaveValue(`!${linkedMrIid}`);
    await expect(draft).toHaveValue('티켓 검토 중 보존할 연결 초안');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

    const after = await snapshot();
    expect(after.issues.filter(issue => issueIds.has(issue.id))).toEqual(before.issues.filter(issue => issueIds.has(issue.id)));
    expect(after.gitlabLinks.filter(link => issueIds.has(link.issueId))).toEqual(before.gitlabLinks
      .filter(link => issueIds.has(link.issueId) && link.id !== manualMr.id)
      .map(link => link.id === oldestPipeline.id ? result.links[0] : link));
    expect(await settings()).toEqual(configured);
    expect(prompts).toEqual([expect.stringMatching(/제목·본문/u), expect.stringMatching(/제목·본문/u)]);
    expect(rejectedTitleSaves.length).toBeGreaterThan(0);
    expect(rejectedTitleSaves.every(body => JSON.parse(body).title === '저장하지 않은 티켓 제목')).toBe(true);
    expect(activityRequests).toEqual([`POST ${exactReviewPath}`, `POST ${exactRefreshPath}`]);
    expect(remoteCalls).toEqual([projectRead, pipelineRead, projectRead, pipelineRead].map(path => ({ method: 'GET', path, credential: token })));
  } finally {
    try {
      for (const id of issueIds) {
        const response = await request.delete(`/api/issues/${id}`);
        if (response.ok()) await request.delete(`/api/trash/${(await response.json() as { trashEntryId: string }).trashEntryId}`);
      }
      const current = await settings();
      if (current.baseUrl === baseUrl) await json(await request.patch(settingsPath, { data: {
        expectedVersion: current.version, baseUrl: '', projectIds: [], token: '', webhookSecret: '', signingToken: '',
      } }));
    } finally {
      remote.closeAllConnections();
      await new Promise<void>((resolve, reject) => remote.close(error => error ? reject(error) : resolve()));
    }
  }
});

test('360px GitLab 저장소별 진행 중 실행을 확인하고 공유한 검토 범위를 복원한다', async ({ page, request }) => {
  test.setTimeout(90_000);
  const suffix = randomUUID().slice(0, 8);
  const activeRepo = 42;
  const similarRepo = 43;
  const secret = `synthetic-repository-review-${randomUUID()}`;
  const remoteCalls: string[] = [];
  const remote = createServer((incoming, response) => {
    remoteCalls.push(incoming.url ?? '/');
    response.writeHead(503).end('{}');
  });
  remote.listen(0, '127.0.0.1');
  await once(remote, 'listening');
  const baseUrl = `http://127.0.0.1:${(remote.address() as AddressInfo).port}/gitlab`;
  const repoPath = (id: number) => `teams/service-${suffix}${id === similarRepo ? '-legacy' : ''}`;
  const snapshot = () => request.get('/api/workspace').then(response => json<WorkspaceSnapshot>(response));
  const settings = () => request.get(settingsPath).then(response => json<GitlabSettings>(response));
  const issueIds = new Set<string>();
  async function makeIssue(projectId: string, title: string) {
    const issue = await json<Issue>(await request.post('/api/issues', { data: { projectId, title: `${title} ${suffix}` } }), 201);
    issueIds.add(issue.id);
    return issue;
  }
  async function send(id: number, repo: number, issue: Issue, group: string, status: string) {
    const { linked } = await json<{ linked: number }>(await request.post(`${settingsPath}/webhook`, {
      headers: { 'X-Gitlab-Event': 'Pipeline Hook', 'X-Gitlab-Token': secret, 'webhook-id': randomUUID() },
      data: { object_kind: 'pipeline', project: { id: repo, web_url: `${baseUrl}/${repoPath(repo)}` }, object_attributes: {
        id, ref: `feature/${issue.key}/${group}-${suffix}`, status, source: 'push', tag: false,
        sha: 'a'.repeat(40), updated_at: new Date(Date.now() - 120_000 + id * 100).toISOString(),
      } },
    }));
    expect(linked).toBe(1);
  }
  try {
    const { projects: [project], users: [member] } = await snapshot();
    const existing = await settings();
    await json(await request.patch(settingsPath, { data: { expectedVersion: existing.version, baseUrl,
      projectIds: [activeRepo, similarRepo], webhookSecret: secret } }));
    const active = await makeIssue(project.id, '주 저장소 개발');
    const similar = await makeIssue(project.id, '유사 저장소 개발');
    for (let id = 1; id <= 13; id++) await send(id, activeRepo, active, `branch-${id}`, id === 1 ? 'pending' : 'running');
    await send(14, activeRepo, active, 'replaced', 'running');
    await send(15, activeRepo, active, 'replaced', 'success');
    await send(16, similarRepo, similar, 'other', 'running');
    const { gitlabLinks } = await snapshot();
    const firstLink = gitlabLinks.find(link => link.issueId === active.id && link.iid === 1)!;
    const [, instance] = firstLink.id.split(':', 2);
    const activeKey = `${instance}:${activeRepo}`;
    const similarKey = `${instance}:${similarRepo}`;

    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`/#/${project.id}/development`);
    const feed = page.getByRole('region', { name: '연결된 개발 활동', exact: true });
    const repository = feed.getByRole('combobox', { name: 'GitLab 활동 저장소', exact: true });
    const scope = feed.getByRole('combobox', { name: '개발 활동 범위', exact: true });
    const query = feed.getByRole('searchbox', { name: '개발 활동 검색', exact: true });
    const pipeline = feed.getByRole('region', { name: '파이프라인', exact: true });
    const rows = pipeline.locator('.gitlab-activity-row');
    const row = (id: number) => rows.filter({ has: page.getByText(`#${id}`, { exact: true }) });
    const pager = pipeline.getByRole('navigation', { name: '파이프라인 페이지 이동', exact: true });
    const panel = page.getByRole('dialog', { name: active.title, exact: true });

    await expect(repository.getByRole('option', { name: `${new URL(baseUrl).host}/gitlab/${repoPath(activeRepo)} (#42)`, exact: true })).toBeAttached();
    await repository.selectOption(activeKey);
    await scope.selectOption('running_pipelines');
    await query.fill(`service-${suffix}`);
    await query.press('Enter');
    await expect(row(13)).toBeVisible();
    await expect(row(14)).toHaveCount(0);
    await expect(row(15)).toHaveCount(0);
    await expect(row(16)).toHaveCount(0);
    await expect(rows).toHaveCount(12);
    await button(pager, '다음').click();
    await expect(rows).toHaveCount(1);
    await expect(row(1)).toBeVisible();
    const shared = new URL(page.url()).hash;
    const params = new URLSearchParams(shared.split('?')[1]);
    expect(params.get('activityRepo')).toBe(activeKey);
    expect(params.get('activityScope')).toBe('running_pipelines');
    expect(params.get('activityPipelinePage')).toBe('2');

    await repository.selectOption(similarKey);
    await expect(rows).toHaveCount(1);
    await expect(row(16)).toBeVisible();
    await expect(page).toHaveURL(url => !new URLSearchParams(url.hash.split('?')[1]).has('activityPipelinePage'));
    await page.goBack();
    await expect(page).toHaveURL(url => url.hash === shared);
    await expect(repository).toHaveValue(activeKey);
    await expect(row(1)).toBeVisible();
    await page.reload();
    await expect(repository).toHaveValue(activeKey);
    await expect(scope).toHaveValue('running_pipelines');
    await expect(query).toHaveValue(`service-${suffix}`);
    const opener = openActivity(row(1));
    await opener.click();
    await expect(selectedActivity(panel)).toHaveAttribute('data-gitlab-link-id', firstLink.id);
    await gitlabRegion(panel).getByRole('combobox', { name: 'GitLab 활동 범위', exact: true }).selectOption('running_pipelines');
    await expect(gitlabRegion(panel).getByText('#14', { exact: true })).toHaveCount(0);
    await button(panel, '업무 상세 닫기').click();
    await expect(opener).toBeFocused();
    await expect(page).toHaveURL(url => url.hash === shared);

    const stale = new URLSearchParams({ activityRepo: `${instance}:99`, activityMember: member.id });
    await page.goto(`/#/${project.id}/development?${stale}`);
    await expect(repository).toHaveValue(`${instance}:99`);
    await expect(feed.getByRole('status')).toHaveText('이 프로젝트에 선택한 저장소의 개발 활동이 없습니다.');
    await button(feed, '활동 필터 초기화').click();
    await expect(repository).toHaveValue('');
    await expect(row(16)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    expect(remoteCalls).toEqual([]);
  } finally {
    try {
      for (const id of issueIds) {
        const response = await request.delete(`/api/issues/${id}`);
        if (response.ok()) await request.delete(`/api/trash/${(await response.json() as { trashEntryId: string }).trashEntryId}`);
      }
      const current = await settings();
      if (current.baseUrl === baseUrl) await json(await request.patch(settingsPath, { data: {
        expectedVersion: current.version, baseUrl: '', projectIds: [], webhookSecret: '',
      } }));
    } finally {
      remote.closeAllConnections();
      await new Promise<void>((resolve, reject) => remote.close(error => error ? reject(error) : resolve()));
    }
  }
});
