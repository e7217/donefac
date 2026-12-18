import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { documentNotificationSpaceId, type DocPage, type Issue, type TeamNotificationPage, type WorkspaceSnapshot } from '../../shared/types';
import { signInAs, signedInUserId } from './auth-helpers';

test('360px에서 프로젝트 업무와 문서 공간을 구독하고 알림의 새 항목을 연다', async ({ page, request }) => {
  const workspace = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const [editor, watcher] = workspace.users;
  const [project, otherProject] = workspace.projects;
  const prefix = `공간 구독 검사 ${randomUUID().slice(0, 8)}`;
  const editorHeaders = { 'X-Actor-Id': editor.id };
  const watcherHeaders = { 'X-Actor-Id': watcher.id };
  const projectSpace = documentNotificationSpaceId(project.id);
  const commonSpace = documentNotificationSpaceId(null);
  const issues: Issue[] = [];
  const documents: DocPage[] = [];

  async function createIssue(projectId: string, label: string) {
    const response = await request.post('/api/issues', {
      headers: editorHeaders, data: { projectId, title: `${prefix} ${label}`, status: 'todo' },
    });
    expect(response.status(), await response.text()).toBe(201);
    const issue = await response.json() as Issue;
    issues.push(issue);
    return issue;
  }

  async function createDocument(projectId: string | null, label: string) {
    const response = await request.post('/api/documents', {
      headers: editorHeaders, data: { projectId, title: `${prefix} ${label}` },
    });
    expect(response.status(), await response.text()).toBe(201);
    const document = await response.json() as DocPage;
    documents.push(document);
    return document;
  }

  async function notificationsFor(targetId: string) {
    const response = await request.get('/api/notifications', { headers: watcherHeaders });
    expect(response.ok(), await response.text()).toBe(true);
    const inbox = await response.json() as TeamNotificationPage;
    return inbox.items.filter(item => item.targetId === targetId).map(item => item.kind);
  }

  const button = (name: string) => page.getByRole('button', { name, exact: true });
  async function checkSubscription(menu: string, label: string, subscribed: boolean, toggle = false) {
    const more = button(menu);
    const item = (active: boolean) => page.getByRole('menuitem', { name: `${label} 구독${active ? ' 해제' : ''}`, exact: true });
    await more.click();
    await expect(item(subscribed)).toBeEnabled();
    if (toggle) {
      await item(subscribed).click();
      await more.click();
      await expect(item(!subscribed)).toBeEnabled();
    }
    await page.keyboard.press('Escape');
  }
  const issueSubscription = (subscribed: boolean, toggle = false) =>
    checkSubscription('업무 목록 동작 더 보기', '프로젝트 업무', subscribed, toggle);
  async function spaceSubscription(team: boolean, subscribed: boolean, toggle = false) {
    await page.goto(`/#/${project.id}/documents${team ? '?scope=team' : ''}`);
    await expect(page.getByRole('textbox', { name: '문서 제목', exact: true })).toBeVisible();
    await button('문서 목록').click();
    await checkSubscription('문서 동작 더 보기', team ? '팀 공통 문서' : '문서 공간', subscribed, toggle);
    await button('문서 목록').click();
  }
  const inbox = page.getByRole('dialog', { name: '팀 알림', exact: true });
  const inInbox = (label: string, title: string) => inbox.getByRole('button').filter({ hasText: label }).filter({ hasText: title });

  test.setTimeout(80_000);
  try {
    await page.setViewportSize({ width: 360, height: 820 });
    await signInAs(page, watcher.id, { reload: false });
    await page.goto(`/#/${project.id}/issues`);
    await issueSubscription(false, true);
    await page.reload();
    expect(await signedInUserId(page)).toBe(watcher.id);
    await issueSubscription(true);
    await button('보드').click();
    await issueSubscription(true);

    await spaceSubscription(false, false, true);
    const projectDocument = await createDocument(project.id, '프로젝트 문서');
    const unrelatedDocument = await createDocument(otherProject.id, '다른 프로젝트 문서');
    const unobservedCommon = await createDocument(null, '구독 전 공통 문서');
    expect(await notificationsFor(projectDocument.id)).toEqual(['document-created']);
    expect(await notificationsFor(unrelatedDocument.id)).toEqual([]);
    expect(await notificationsFor(unobservedCommon.id)).toEqual([]);

    await spaceSubscription(true, false, true);
    await signInAs(page, editor.id);
    await spaceSubscription(false, false);
    await spaceSubscription(true, false);
    await signInAs(page, watcher.id);
    await spaceSubscription(false, true);
    await spaceSubscription(true, true);
    const commonDocument = await createDocument(null, '구독 뒤 공통 문서');
    const projectIssue = await createIssue(project.id, '프로젝트 업무');
    const unrelatedIssue = await createIssue(otherProject.id, '다른 프로젝트 업무');
    expect(await notificationsFor(commonDocument.id)).toEqual(['document-created']);
    expect(await notificationsFor(projectIssue.id)).toEqual(['issue-created']);
    expect(await notificationsFor(unrelatedIssue.id)).toEqual([]);

    await button('알림').click();
    await inInbox('새 업무', projectIssue.title).click();
    const issuePanel = page.getByRole('dialog', { name: projectIssue.title, exact: true });
    await expect(issuePanel).toBeVisible();
    await issuePanel.getByRole('button', { name: '업무 상세 닫기', exact: true }).click();
    await issueSubscription(true, true);
    expect(await notificationsFor((await createIssue(project.id, '구독 해제 뒤 업무')).id)).toEqual([]);

    await button('알림').click();
    await inInbox('새 문서', commonDocument.title).click();
    await expect(page.getByRole('textbox', { name: '문서 제목', exact: true })).toHaveValue(commonDocument.title);
    await spaceSubscription(true, true, true);
    await spaceSubscription(false, true);
    expect(await notificationsFor((await createDocument(null, '구독 해제 뒤 공통 문서')).id)).toEqual([]);
  } finally {
    for (const [type, id] of [['project', project.id], ['space', projectSpace], ['space', commonSpace]]) {
      await request.put(`/api/notifications/subscriptions/${type}/${encodeURIComponent(id)}`, {
        headers: watcherHeaders, data: { subscribed: false },
      });
    }
    for (const issue of issues) await request.delete(`/api/issues/${issue.id}`, { headers: editorHeaders });
    for (const document of documents) await request.delete(`/api/documents/${document.id}`, { headers: editorHeaders });
  }
});
