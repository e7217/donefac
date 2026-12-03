import { test, expect } from '@playwright/test';
import type { Issue, WorkspaceSnapshot } from '../../shared/types';
import { issueSaveStatus, waitIssueSaved } from './issue-detail-helpers';

test('미저장 업무 편집은 외부 변경·댓글 새로고침에도 유지되며 이전 버전으로 충돌 검사된다', async ({ page, request }) => {
  const snapshot = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const created = await (await request.post('/api/issues', { data: { projectId: snapshot.projects[0].id, title: `동시 편집 검사 ${Date.now()}`, description: '편집 시작 내용' } })).json() as Issue;
  let releaseSave: () => void = () => undefined;
  const saveGate = new Promise<void>(resolve => { releaseSave = resolve; });
  try {
    await page.goto(`/#/${created.projectId}/issues?issue=${created.id}`);
    const panel = page.getByRole('dialog');
    const title = panel.getByLabel('제목', { exact: true });
    const body = panel.getByRole('textbox', { name: '본문', exact: true });
    const banner = panel.getByRole('alert').filter({ hasText: '다른 사람의 변경사항이 있습니다' });
    await expect(title).toHaveValue(created.title);
    // The title autosaves; the request is held until a colleague has saved over the same version.
    await page.route(`**/api/issues/${created.id}`, async route => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      await saveGate;
      await route.fallback();
    });
    const saveResponse = page.waitForResponse(response => response.url().endsWith(`/api/issues/${created.id}`) && response.request().method() === 'PATCH');
    await title.fill('내가 작성 중인 제목');
    await title.press('Enter');

    const remote = await request.patch(`/api/issues/${created.id}`, { data: { expectedVersion: created.version, title: '다른 작업자가 저장한 제목', description: '다른 작업자가 저장한 설명' } });
    expect(remote.ok()).toBeTruthy();
    releaseSave();
    const response = await saveResponse;
    expect(response.request().postDataJSON().expectedVersion).toBe(created.version);
    expect(response.status()).toBe(409);
    await expect(banner).toBeVisible();

    await panel.getByLabel('댓글 내용').fill('댓글 등록으로 새 작업공간 정보를 불러옵니다.');
    await panel.getByRole('button', { name: '댓글 등록', exact: true }).click();
    await expect(panel.getByText('댓글 등록으로 새 작업공간 정보를 불러옵니다.', { exact: true })).toBeVisible();
    await expect(title).toHaveValue('내가 작성 중인 제목');
    // Only the conflicting title waits; the body I did not edit follows the colleague's.
    await expect(body).toHaveText('다른 작업자가 저장한 설명');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('내가 쓴 제목은 그대로 남아 있고');
    const after = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
    expect(after.issues.find(issue => issue.id === created.id)).toMatchObject({ title: '다른 작업자가 저장한 제목', description: '다른 작업자가 저장한 설명' });

    page.on('dialog', dialog => void dialog.accept());
    await banner.getByRole('button', { name: '최신 내용 보기', exact: true }).click();
    await expect(banner).toHaveCount(0);
    await expect(title).toHaveValue('다른 작업자가 저장한 제목');
    await expect(body).toHaveText('다른 작업자가 저장한 설명');

    await title.fill('최신 버전 위에 새로 편집한 제목');
    await title.press('Enter');
    await waitIssueSaved(panel);
    await expect.poll(async () => { const value = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot; return value.issues.find(issue => issue.id === created.id)?.title; }).toBe('최신 버전 위에 새로 편집한 제목');
  } finally { releaseSave(); await page.unrouteAll({ behavior: 'ignoreErrors' }); await request.delete(`/api/issues/${created.id}`); }
});

test('미저장 업무는 닫기와 다른 업무 이동을 취소할 수 있고 승인 뒤에는 확인이 중복되지 않는다', async ({ page, request }) => {
  const snapshot = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const parent = await (await request.post('/api/issues', { data: { projectId: snapshot.projects[0].id, title: `이동 확인 부모 ${Date.now()}` } })).json() as Issue;
  let child: Issue | undefined;
  try {
    child = await (await request.post('/api/issues', { data: { projectId: parent.projectId, parentId: parent.id, title: `이동 확인 자식 ${Date.now()}` } })).json() as Issue;
    // The title autosaves; a rejected save leaves it unsaved, which is what leaving must protect.
    await page.route(`**/api/issues/${parent.id}`, route => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: '저장 거부 검사' }) })
      : route.fallback());
    await page.goto(`/#/${parent.projectId}/issues?issue=${parent.id}`);
    const panel = page.getByRole('dialog');
    await panel.getByLabel('제목', { exact: true }).fill('보존되어야 하는 미저장 제목');
    await expect(issueSaveStatus(panel)).toHaveText(/^저장하지 못했습니다/, { timeout: 10_000 });
    page.once('dialog', dialog => dialog.dismiss());
    await panel.getByRole('button', { name: '업무 상세 닫기', exact: true }).click();
    await expect(panel.getByLabel('제목', { exact: true })).toHaveValue('보존되어야 하는 미저장 제목');

    page.once('dialog', dialog => dialog.dismiss());
    expect(await page.evaluate(() => window.dispatchEvent(new Event('donefac:navigate', { cancelable: true })))).toBe(false);
    await expect(panel.getByLabel('제목', { exact: true })).toHaveValue('보존되어야 하는 미저장 제목');

    const childButton = panel.locator('.issue-related-row').filter({ hasText: child.title });
    page.once('dialog', dialog => dialog.dismiss());
    await childButton.click();
    await expect(panel.getByLabel('제목', { exact: true })).toHaveValue('보존되어야 하는 미저장 제목');

    let dialogCount = 0;
    const accept = async (dialog: import('@playwright/test').Dialog) => { dialogCount++; await dialog.accept(); };
    page.on('dialog', accept);
    await childButton.click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: child.title, exact: true })).toBeVisible();
    expect(dialogCount).toBe(1);
    page.off('dialog', accept);
    await page.getByRole('button', { name: '업무 상세 닫기', exact: true }).click();
    await expect(page.locator('.issue-detail-panel')).toHaveCount(0);
    expect((await (await request.get('/api/workspace')).json() as WorkspaceSnapshot).issues.find(issue => issue.id === parent.id)?.title).toBe(parent.title);
  } finally { await page.unrouteAll({ behavior: 'ignoreErrors' }); if (child) await request.delete(`/api/issues/${child.id}`); await request.delete(`/api/issues/${parent.id}`); }
});

test('저장 응답을 기다리는 동안 입력과 탐색을 잠그고 응답 후에는 다음 편집을 유지한다', async ({ page, request }) => {
  const snapshot = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const issue = await (await request.post('/api/issues', { data: { projectId: snapshot.projects[0].id, title: `지연 저장 검사 ${Date.now()}` } })).json() as Issue;
  let releaseResponse: () => void = () => undefined;
  let reachedResponse: () => void = () => undefined;
  const responseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
  const intercepted = new Promise<void>(resolve => { reachedResponse = resolve; });
  const sent: Record<string, unknown>[] = [];
  try {
    await page.goto(`/#/${issue.projectId}/issues?issue=${issue.id}`);
    const panel = page.getByRole('dialog');
    const title = panel.getByLabel('제목', { exact: true });
    await expect(title).toHaveValue(issue.title);
    await page.route(`**/api/issues/${issue.id}`, async route => {
      if (route.request().method() !== 'PATCH') { await route.continue(); return; }
      sent.push(route.request().postDataJSON());
      const response = await route.fetch();
      reachedResponse();
      await responseGate;
      await route.fulfill({ response });
    });
    await title.fill('저장 요청에 담긴 제목');
    await title.press('Enter');
    await intercepted;
    await expect(issueSaveStatus(panel)).toHaveText('저장 중…');
    // Autosave keeps the fields open while saving; leaving is what must wait for the answer or be confirmed.
    const asked: string[] = [];
    page.on('dialog', dialog => { asked.push(dialog.message()); void dialog.dismiss(); });
    await panel.getByRole('button', { name: '업무 상세 닫기', exact: true }).click();
    await expect.poll(() => asked.length).toBe(1);
    expect(asked[0]).toContain('저장하는 중');
    expect(await page.evaluate(() => window.dispatchEvent(new Event('donefac:navigate', { cancelable: true })))).toBe(false);
    expect(asked).toHaveLength(2);
    await expect(panel).toBeVisible();
    await expect(title).toHaveValue('저장 요청에 담긴 제목');
    // An edit made while the first save is in flight is kept and sent after it, on the new version.
    await title.fill('응답 이후 이어서 편집한 제목');
    await title.press('Enter');
    expect(sent).toHaveLength(1);

    releaseResponse();
    await waitIssueSaved(panel);
    await expect(title).toHaveValue('응답 이후 이어서 편집한 제목');
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ title: '저장 요청에 담긴 제목', expectedVersion: issue.version });
    expect(sent[1]).toMatchObject({ title: '응답 이후 이어서 편집한 제목', expectedVersion: issue.version + 1 });
    const saved = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
    expect(saved.issues.find(value => value.id === issue.id)?.title).toBe('응답 이후 이어서 편집한 제목');
  } finally { releaseResponse(); await page.unrouteAll({ behavior: 'ignoreErrors' }); await request.delete(`/api/issues/${issue.id}`); }
});
