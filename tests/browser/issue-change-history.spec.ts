import { randomUUID } from 'node:crypto';
import { expect, test, type APIResponse, type Response } from '@playwright/test';
import type { Issue, WorkspaceSnapshot } from '../../shared/types';
import { editIssueBody, openActivityTab, setIssueProperty, waitIssueSaved } from './issue-detail-helpers';
import { signInAs } from './auth-helpers';

async function json<T>(response: APIResponse | Response, status = 200): Promise<T> {
  expect(response.status(), (await response.text()).slice(0, 1200)).toBe(status);
  return response.json();
}

test.use({ viewport: { width: 360, height: 820 } });

test('360px에서 필드의 변경 전후를 더 읽고 티켓 편집 초안을 보존한다', async ({ page, request }) => {
  test.setTimeout(65_000);
  const { projects: [project], users: [actor, peer] } = await json<WorkspaceSnapshot>(await request.get('/api/workspace'));
  const suffix = randomUUID().slice(0, 8);
  const title = `필드 이력 검증 ${suffix}`;
  const firstDescription = `최초 설명 ${suffix}`;
  const savedDescription = `저장한 첫 변경 ${suffix}`;
  const draftDescription = `아직 저장하지 않은 설명 ${suffix}`;
  const headers = { 'X-Actor-Id': actor.id };
  const issue = await json<Issue>(await request.post('/api/issues', {
    headers, data: { projectId: project.id, title, description: firstDescription, priority: 'medium' },
  }), 201);
  const issuePath = `/api/issues/${issue.id}`;
  const historyPath = `${issuePath}/change-history`;
  try {
    let current = await json<Issue>(await request.patch(issuePath, { headers, data: { expectedVersion: issue.version, description: savedDescription } }));
    for (let i = 0; i < 20; i++) {
      current = await json<Issue>(await request.patch(issuePath, { headers, data: {
        expectedVersion: current.version, priority: i % 2 === 0 ? 'low' : 'medium',
      } }));
    }

    const historyRequests: string[] = [];
    page.on('request', sent => { if (new URL(sent.url()).pathname === historyPath) historyRequests.push(sent.url()); });
    await signInAs(page, actor.id, { reload: false });
    await page.goto(`/#/${project.id}/issues?issue=${issue.id}`);
    const ticket = page.getByRole('dialog', { name: title, exact: true });
    const description = ticket.getByRole('textbox', { name: '본문', exact: true });
    // Each property saves on its own now, so priority and assignee are two history entries.
    const savingPriority = page.waitForResponse(response => new URL(response.url()).pathname === issuePath && response.request().method() === 'PATCH');
    await setIssueProperty(ticket, '우선순위', '높음');
    expect(await json<Issue>(await savingPriority)).toMatchObject({ priority: 'high' });
    const savingAssignee = page.waitForResponse(response => new URL(response.url()).pathname === issuePath && response.request().method() === 'PATCH');
    await setIssueProperty(ticket, '담당자', peer.name);
    const changed = await json<Issue>(await savingAssignee);
    expect(changed).toMatchObject({ priority: 'high', assigneeId: peer.id });
    expect(historyRequests).toHaveLength(0);

    await openActivityTab(ticket, '변경 이력');
    const history = ticket.getByRole('region', { name: '필드 변경 기록', exact: true });
    const entries = history.getByRole('list', { name: '필드 변경 목록', exact: true }).getByRole('listitem');
    await expect(entries).toHaveCount(20);
    const newest = entries.first();
    await expect(newest.getByText(actor.name, { exact: true })).toBeVisible();
    await expect(newest).toContainText('변경 전');
    await expect(newest).toContainText('변경 후');
    await expect(newest).toContainText(peer.name);
    await expect(newest.locator('time')).toHaveAttribute('datetime', changed.updatedAt);
    await expect(entries.nth(1)).toContainText('보통');
    await expect(entries.nth(1)).toContainText('높음');
    await expect(ticket.getByRole('region', { name: 'Donefac 변경 이력', exact: true })).toBeVisible();
    expect(historyRequests).toHaveLength(1);
    await expect(history).not.toContainText(savedDescription);
    await history.getByRole('button', { name: '이전 변경 더 보기', exact: true }).click();
    await expect(entries).toHaveCount(23);
    expect(new URL(historyRequests[1]).searchParams.get('beforeVersion')).toBeTruthy();
    await expect(entries.last()).toContainText(firstDescription);
    await expect(entries.last()).toContainText(savedDescription);
    await expect(history).not.toContainText(draftDescription);
    const panel = ticket.locator('.issue-panel-content');
    expect(await panel.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);

    // The body stays above the activity tabs: an edit made while reading history is kept and saved,
    // and the history reloads with it.
    await editIssueBody(ticket, draftDescription);
    await waitIssueSaved(ticket);
    await expect(entries.first()).toContainText(draftDescription);
    await openActivityTab(ticket, '댓글');
    await expect(description).toHaveText(draftDescription);
    expect((await json<WorkspaceSnapshot>(await request.get('/api/workspace'))).issues.find(value => value.id === issue.id)?.description).toBe(draftDescription);
  } finally {
    const removed = await request.delete(issuePath, { headers });
    if (removed.ok()) {
      const { trashEntryId } = await removed.json() as { trashEntryId: string };
      expect((await request.delete(`/api/trash/${trashEntryId}`, { headers })).ok()).toBeTruthy();
    }
  }
});
