import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import type { DocPage, RichContent, WorkspaceSnapshot } from '../../shared/types';
import { editorCaret } from './document-editor-helpers';
import { waitCollaborationStarted } from './document-save-helpers';

// The handle is for the default screen, where the formatting toolbar is hidden.
test.use({ storageState: { cookies: [], origins: [] } });

const paragraph = (text: string): RichContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const heading = (text: string): RichContent => ({ type: 'heading', attrs: { level: 2, sectionId: randomUUID() }, content: [{ type: 'text', text }] });

async function create(request: APIRequestContext, content: RichContent[]) {
  const workspace = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const response = await request.post('/api/documents', { data: {
    projectId: workspace.projects[0].id, title: `블록 손잡이 ${randomUUID().slice(0, 8)}`, content: { type: 'doc', content },
  } });
  expect(response.status(), await response.text()).toBe(201);
  return { document: await response.json() as DocPage, users: workspace.users };
}

async function cleanup(request: APIRequestContext, id: string) {
  const removed = await request.delete(`/api/documents/${id}`);
  if (removed.ok()) await request.delete(`/api/trash/${(await removed.json() as { trashEntryId: string }).trashEntryId}`);
}

async function open(page: Page, document: DocPage) {
  await page.goto(`/#/${document.projectId}/documents/${document.id}`);
  await expect(page.getByRole('textbox', { name: '문서 제목', exact: true })).toHaveValue(document.title);
  await waitCollaborationStarted(page);
}

function order(page: Page) {
  return page.locator('.docs-live-prose > *').evaluateAll(nodes => {
    while (nodes.at(-1)?.matches('p') && !nodes.at(-1)?.textContent) nodes.pop();
    return nodes.map(node => node.textContent);
  });
}

const block = (page: Page, text: string) => page.locator('.docs-live-prose > *').filter({ hasText: text }).first();
const handle = (page: Page) => page.getByRole('button', { name: '블록 메뉴', exact: true });
const menu = (page: Page) => page.getByRole('menu', { name: '블록 메뉴', exact: true });

async function hover(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + 12, box.y + Math.min(box.height / 2, 12));
  await expect(handle(page)).toBeVisible();
}

async function openMenu(page: Page, target: Locator) {
  await hover(page, target);
  await handle(page).click();
  await expect(menu(page)).toBeVisible();
}

async function drag(page: Page, source: Locator, target: Locator, edge: 'top' | 'bottom') {
  await hover(page, source);
  const from = (await handle(page).boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  const y = edge === 'top' ? to.y + 2 : to.y + to.height - 2;
  await page.mouse.move(from.x + from.width / 2, from.y + 10, { steps: 3 });
  await page.mouse.move(from.x + from.width / 2, y, { steps: 8 });
  await expect(page.locator('.docs-block-drop-line')).toBeVisible();
  await page.mouse.up();
}

test('the block handle moves, copies, deletes and turns blocks without the toolbar', async ({ page, request }) => {
  test.setTimeout(90_000);
  const { document } = await create(request, [paragraph('하나'), paragraph('둘'), heading('셋 제목'), paragraph('넷')]);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, document);
    await expect(page.getByRole('toolbar', { name: '문서 서식' }).getByRole('button', { name: '블록 삽입', exact: true })).toHaveCount(0);
    await expect.poll(() => order(page)).toEqual(['하나', '둘', '셋 제목', '넷']);

    // The handle follows the pointer; pressing it opens the block menu.
    await openMenu(page, block(page, '하나'));
    await expect(menu(page).getByRole('menuitem')).toHaveText(['위로 이동', '아래로 이동', '복제', '삭제', '이 블록에 댓글']);
    await expect(menu(page).getByRole('menuitem', { name: '위로 이동', exact: true })).toBeDisabled();
    await expect(menu(page).getByRole('menuitemcheckbox')).toHaveText(['본문', '제목 1', '제목 2', '제목 3', '글머리 목록', '번호 목록', '체크리스트', '인용']);
    await menu(page).getByRole('menuitem', { name: '아래로 이동', exact: true }).click();
    await expect.poll(() => order(page)).toEqual(['둘', '하나', '셋 제목', '넷']);

    await openMenu(page, block(page, '넷'));
    await menu(page).getByRole('menuitem', { name: '복제', exact: true }).click();
    await expect.poll(() => order(page)).toEqual(['둘', '하나', '셋 제목', '넷', '넷']);
    await openMenu(page, block(page, '넷').last());
    await menu(page).getByRole('menuitem', { name: '삭제', exact: true }).click();
    await expect.poll(() => order(page)).toEqual(['둘', '하나', '셋 제목', '넷']);

    await openMenu(page, block(page, '둘'));
    await menu(page).getByRole('menuitemcheckbox', { name: '제목 2(으)로 전환', exact: true }).click();
    await expect(page.locator('.docs-live-prose > h2').filter({ hasText: '둘' })).toHaveCount(1);
    await openMenu(page, block(page, '셋 제목'));
    await expect(menu(page).getByRole('menuitem', { name: '절 링크 복사', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);

    // Right-clicking the handle opens the same menu; the body keeps the browser's own menu.
    await hover(page, block(page, '하나'));
    await handle(page).click({ button: 'right' });
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press('Escape');

    // Dragging the handle moves the block several places as one move.
    await drag(page, block(page, '둘'), block(page, '넷'), 'bottom');
    await expect.poll(() => order(page)).toEqual(['하나', '셋 제목', '넷', '둘']);

    // Keyboard: Ctrl+Shift+↑/↓ moves the caret block and Ctrl+Shift+\ opens its menu.
    await block(page, '넷').click();
    await expect.poll(async () => (await editorCaret(page))?.block).toBe('넷');
    await page.keyboard.press('Control+Shift+ArrowUp');
    await expect.poll(() => order(page)).toEqual(['하나', '넷', '셋 제목', '둘']);
    await page.keyboard.press('Control+Shift+Backslash');
    await expect(menu(page)).toBeVisible();
    await expect(menu(page).getByRole('menuitem', { name: '위로 이동', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
    await expect(page.locator('.docs-live-prose')).toBeFocused();

    // The move is saved for everyone.
    await page.reload();
    await waitCollaborationStarted(page);
    await expect.poll(() => order(page)).toEqual(['하나', '넷', '셋 제목', '둘']);
  } finally { await cleanup(request, document.id); }
});

test('a dragged block keeps a peer’s caret and typing inside it', async ({ page, browser, baseURL, request }) => {
  test.setTimeout(90_000);
  const { document, users } = await create(request, [paragraph('알파'), heading('옮길 제목'), paragraph('베타'), paragraph('감마')]);
  const peerContext = await browser.newContext({ baseURL, viewport: { width: 1200, height: 900 }, storageState: { cookies: [], origins: [] } });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(actor => localStorage.setItem('donefac.actor', actor), users[0].id);
    await peerContext.addInitScript(actor => localStorage.setItem('donefac.actor', actor), users[1].id);
    const peer = await peerContext.newPage();
    await open(page, document);
    await open(peer, document);
    await expect(page.locator('.docs-collaboration-presence')).toContainText('2명 접속');

    await block(peer, '옮길 제목').click();
    await peer.keyboard.press('Home');
    await expect.poll(async () => (await editorCaret(peer))?.block).toBe('옮길 제목');
    await drag(page, block(page, '옮길 제목'), block(page, '감마'), 'bottom');
    await expect.poll(() => order(peer)).toEqual(['알파', '베타', '감마', '옮길 제목']);
    await peer.keyboard.insertText('동료 ');
    await expect.poll(() => order(page)).toEqual(['알파', '베타', '감마', '동료 옮길 제목']);
  } finally {
    await peerContext.close();
    await cleanup(request, document.id);
  }
});

test('360px shows the handle for the caret block and limited blocks cannot be copied', async ({ page, request }) => {
  test.setTimeout(60_000);
  const excerpt: RichContent = { type: 'documentExcerpt', attrs: { hidden: false }, content: [paragraph('발췌한 결정')] };
  const { document } = await create(request, [paragraph('위 문단'), excerpt, paragraph('아래 문단')]);
  try {
    await page.setViewportSize({ width: 360, height: 800 });
    await open(page, document);
    await expect(handle(page)).toBeHidden();
    await block(page, '위 문단').click();
    await expect.poll(async () => (await editorCaret(page))?.block).toBe('위 문단');
    await expect(handle(page)).toBeVisible();
    const box = (await handle(page).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    await handle(page).click();
    await menu(page).getByRole('menuitem', { name: '아래로 이동', exact: true }).click();
    // The excerpt block's text also holds its own controls.
    await expect.poll(() => order(page)).toEqual([expect.stringContaining('발췌한 결정'), '위 문단', '아래 문단']);

    await page.locator('.docs-live-prose').getByText('발췌한 결정', { exact: true }).click();
    await expect.poll(async () => (await editorCaret(page))?.block).toBe('발췌한 결정');
    await expect(handle(page)).toBeVisible();
    await handle(page).click();
    const copy = menu(page).getByRole('menuitem', { name: '복제', exact: true });
    await expect(copy).toBeDisabled();
    await expect(copy).toHaveAttribute('title', '이 문서에 이미 발췌 구역이 있습니다.');
    const bounds = (await menu(page).boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(360);
    await page.keyboard.press('Escape');
  } finally { await cleanup(request, document.id); }
});
