import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import type { DocPage, WorkspaceSnapshot } from '../../shared/types';

async function purge(request: APIRequestContext, id: string) {
  const snapshot = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const document = snapshot.documents.find(item => item.id === id);
  if (!document) return;
  const archived = await request.delete(`/api/documents/${id}?expectedVersion=${document.version}`);
  expect(archived.ok(), await archived.text()).toBe(true);
  const purged = await request.delete(`/api/trash/${(await archived.json() as { trashEntryId: string }).trashEntryId}`);
  expect(purged.ok(), await purged.text()).toBe(true);
}

test('문서 화면은 페이지 머리 없이 가득 차고 공간 동작은 더보기 메뉴에 있다', async ({ page, request }) => {
  const snapshot = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const project = snapshot.projects[0];
  const created = await request.post('/api/documents', { data: { projectId: project.id, title: `공간 동작 검사 ${randomUUID().slice(0, 8)}` } });
  expect(created.status(), await created.text()).toBe(201);
  const document = await created.json() as DocPage;
  try {
    await page.goto(`/#/${project.id}/documents/${document.id}`);
    const tree = page.getByRole('complementary', { name: '문서 목록', exact: true });
    await expect(tree).toBeVisible();

    // The screen name stays for screen readers, but no eyebrow, big title or slogan is drawn.
    const heading = page.getByRole('heading', { name: '문서', level: 1, exact: true });
    await expect(heading).toHaveClass(/sr-only/);
    await expect(page.getByText('KNOWLEDGE', { exact: true })).toHaveCount(0);
    await expect(page.getByText('아이디어부터 결정까지, 팀의 지식을 한곳에.')).toHaveCount(0);

    // The tree, document and panel fill the area under the section tabs edge to edge.
    const layout = page.locator('.docs-layout');
    const main = await page.locator('main.main-content').boundingBox();
    const box = await layout.boundingBox();
    expect(box && main).toBeTruthy();
    expect(Math.abs(box!.x - main!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(box!.x + box!.width - (main!.x + main!.width))).toBeLessThanOrEqual(1);
    await expect(layout).toHaveCSS('border-top-width', '0px');

    // The info panel starts closed and opens from its toggle.
    const details = page.getByRole('complementary', { name: '문서 상세 정보', exact: true });
    await expect(details).toHaveCount(0);
    await page.getByRole('button', { name: '정보 패널 열기', exact: true }).click();
    await expect(details).toBeVisible();
    await page.getByRole('button', { name: '정보 패널 닫기', exact: true }).click();
    await expect(details).toHaveCount(0);

    // Space subscriptions are icon buttons that keep their names.
    const subscribe = tree.getByRole('button', { name: '문서 공간 구독', exact: true });
    await expect(subscribe).toBeVisible();
    await expect(subscribe).toHaveAttribute('title', '문서 공간 구독');
    await expect(subscribe).not.toContainText('구독');

    // Every action is reachable from the keyboard and returns focus to the menu button.
    const trigger = tree.getByRole('button', { name: '문서 동작 더 보기', exact: true });
    const runFromMenu = async (name: string) => {
      await trigger.focus();
      await page.keyboard.press('Enter');
      const item = page.getByRole('menuitem', { name, exact: true });
      await expect(item).toBeVisible();
      await item.focus();
      await page.keyboard.press('Enter');
    };
    await trigger.click();
    await expect(page.getByRole('menuitem')).toHaveText(['새 문서', '팀 템플릿 관리', 'Markdown ZIP 가져오기', 'Markdown ZIP 내보내기']);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();

    for (const [action, dialogName] of [
      ['새 문서', '새 문서 만들기'],
      ['팀 템플릿 관리', '팀 문서 템플릿'],
      ['Markdown ZIP 내보내기', '문서 Markdown ZIP 내보내기'],
      ['Markdown ZIP 가져오기', 'Markdown ZIP 가져오기'],
    ] as const) {
      await runFromMenu(action);
      const dialog = page.getByRole('dialog', { name: dialogName, exact: true });
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  } finally {
    await purge(request, document.id);
  }
});

test('닫힌 정보 패널 버튼은 문서 댓글 수를 알린다', async ({ page, request }) => {
  const snapshot = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const project = snapshot.projects[0];
  const author = snapshot.users[0];
  const created = await request.post('/api/documents', { data: { projectId: project.id, title: `댓글 수 검사 ${randomUUID().slice(0, 8)}` } });
  expect(created.status(), await created.text()).toBe(201);
  const document = await created.json() as DocPage;
  try {
    await page.goto(`/#/${project.id}/documents/${document.id}`);
    const toggle = page.getByRole('button', { name: '정보 패널 열기', exact: true });
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toHaveAttribute('aria-description');
    await expect(toggle).toHaveText('');

    for (const body of ['첫 번째 합성 의견', '두 번째 합성 의견']) {
      const comment = await request.post('/api/comments', { headers: { 'X-Actor-Id': author.id }, data: { resourceType: 'document', resourceId: document.id, body } });
      expect(comment.status(), await comment.text()).toBe(201);
    }
    // With the panel closed the list is not polled; returning to the tab reloads it.
    await page.evaluate(() => {
      Object.defineProperty(globalThis.document, 'visibilityState', { configurable: true, get: () => 'visible' });
      globalThis.document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(toggle).toHaveAttribute('aria-description', '댓글 2개');
    await expect(toggle).toHaveText('2');

    await toggle.click();
    const details = page.getByRole('complementary', { name: '문서 상세 정보', exact: true });
    await expect(details.locator('.docs-detail-tabs').getByRole('button', { name: /^댓글/ })).toContainText('2');
    const close = page.getByRole('button', { name: '정보 패널 닫기', exact: true });
    await expect(close).toHaveText('');
    await expect(close).not.toHaveAttribute('aria-description');
  } finally {
    await purge(request, document.id);
  }
});
