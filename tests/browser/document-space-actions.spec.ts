import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { blockCollaborationStart, documentSaveState, failDocumentSaves, waitManualEditor } from './document-save-helpers';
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
    await expect(page.getByRole('menuitem')).toHaveText(['문서 공간 구독', '새 문서', '템플릿으로 시작하기', '팀 템플릿 관리', 'Markdown ZIP 가져오기', 'Markdown ZIP 내보내기']);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();

    for (const [action, dialogName] of [
      ['새 문서', '새 문서 만들기'],
      ['템플릿으로 시작하기', '새 문서 만들기'],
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

test('프로젝트 전환과 팀 공통 문서에서 목록·검색·생성 공간을 분리한다', async ({ page, request }) => {
  const { projects: [first, second] } = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const prefix = `공간 전환 ${randomUUID().slice(0, 8)}`;
  const ids: string[] = [];
  const create = async (projectId: string, name: string) => {
    const response = await request.post('/api/documents', { data: { projectId, title: `${prefix} ${name}` } });
    expect(response.status()).toBe(201);
    const document = await response.json() as DocPage;
    ids.push(document.id);
    return document;
  };
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const tree = page.getByRole('complementary', { name: '문서 목록', exact: true });
  const search = tree.getByRole('textbox', { name: '문서 찾기' });
  const title = page.getByRole('textbox', { name: '문서 제목', exact: true });
  const createDialog = page.getByRole('dialog', { name: '새 문서 만들기' });
  const destination = createDialog.getByRole('combobox', { name: '공간', exact: true });
  try {
    const a = await create(first.id, '첫 프로젝트');
    const b = await create(second.id, '둘째 프로젝트');
    await page.goto(`/#/${first.id}/documents/${a.id}`);
    await expect(title).toHaveValue(a.title);
    await expect(button('팀 공통 문서')).toHaveCount(0);
    await expect(tree.locator('.docs-tree-group')).toHaveCount(0);
    await search.fill(prefix);
    await expect(tree.locator('.docs-tree-result-title')).toHaveText([a.title]);
    await button('프로젝트 메뉴').click();
    await expect(title).toHaveValue(a.title);
    await button('문서').click();
    await expect(search).toHaveValue(prefix);
    await expect(title).toHaveValue(a.title);
    await button(`프로젝트 전환, ${first.name}`).click();
    await page.getByRole('menuitem').filter({ hasText: second.name }).click();
    await expect(search).toHaveValue('');
    await expect(tree.getByText(b.title, { exact: true })).toBeVisible();
    await expect(tree.getByText(a.title, { exact: true })).toHaveCount(0);
    await button('프로젝트 문서 추가').click();
    await expect(destination).toHaveValue(second.id);
    await page.keyboard.press('Escape');
    await button('프로젝트 메뉴').click();
    await button('팀 공통 문서').click();
    await expect(button('전체 메뉴')).toBeVisible();
    await expect(button('스프린트')).toHaveCount(0);
    await expect(tree.getByText(b.title, { exact: true })).toHaveCount(0);
    await button('팀 공통 문서 추가').click();
    await expect(destination).toHaveValue('');
    const teamTitle = `${prefix} 공통`;
    await createDialog.getByRole('textbox', { name: '문서 제목' }).fill(teamTitle);
    const created = page.waitForResponse(response => response.url().endsWith('/api/documents') && response.request().method() === 'POST');
    await createDialog.getByRole('button', { name: '문서 만들기', exact: true }).click();
    const team = await (await created).json() as DocPage;
    ids.push(team.id);
    expect(team.projectId).toBeNull();
    await expect(title).toHaveValue(teamTitle);
    await page.reload();
    await expect(button('전체 메뉴')).toBeVisible();
    await search.fill(prefix);
    await expect(tree.locator('.docs-tree-result-title')).toHaveText([teamTitle]);
    await button('전체 메뉴').click();
    await expect(button('팀 공통 문서')).toHaveAttribute('aria-current', 'page');
    await expect(button('문서')).not.toHaveAttribute('aria-current', 'page');
    await button('문서').click();
    await expect(search).toHaveValue('');
    await expect(tree.getByText(b.title, { exact: true })).toBeVisible();
    await expect(tree.getByText(teamTitle, { exact: true })).toHaveCount(0);
    await page.goBack();
    await expect(title).toHaveValue(teamTitle);
    await expect(button('전체 메뉴')).toBeVisible();
  } finally {
    for (const id of ids.reverse()) await purge(request, id);
  }
});

test('문서 편집 중 공간 이동을 취소해도 초안과 검색이 유지된다', async ({ page, request }) => {
  const { projects: [project] } = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const title = `공간 이동 취소 ${randomUUID().slice(0, 8)}`;
  const response = await request.post('/api/documents', { data: { title, projectId: project.id } });
  expect(response.status()).toBe(201);
  const { id } = await response.json() as DocPage;
  try {
    await blockCollaborationStart(page);
    await failDocumentSaves(page, id);
    await page.goto(`/#/${project.id}/documents/${id}`);
    await waitManualEditor(page);
    const search = page.getByRole('textbox', { name: '문서 찾기' });
    await search.fill(title);
    const editor = page.locator('.docs-prose[contenteditable="true"]');
    await editor.fill('저장 전 편집 내용');
    await expect(documentSaveState(page)).toHaveText('저장 결과 미확인');
    await page.getByRole('button', { name: '프로젝트 메뉴', exact: true }).click();
    let prompted = false;
    page.once('dialog', async dialog => { prompted = true; await dialog.dismiss(); });
    await page.getByRole('button', { name: '팀 공통 문서', exact: true }).click();
    expect(prompted).toBe(true);
    await page.getByRole('button', { name: '문서', exact: true }).click();
    await expect(page).toHaveURL(url => url.hash.endsWith(id));
    await expect(editor).toHaveText('저장 전 편집 내용');
    await expect(search).toHaveValue(title);
  } finally {
    await purge(request, id);
  }
});
