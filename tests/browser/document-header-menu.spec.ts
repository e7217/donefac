import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { DocPage, WorkspaceSnapshot } from '../../shared/types';
import { documentMenuButton } from './document-editor-helpers';
import { waitCollaborationStarted } from './document-save-helpers';

// This check covers the defaults, so it runs without the shown toolbar the other checks start with.
test.use({ storageState: { cookies: [], origins: [] } });

test('the document header keeps a few actions and moves the rest into the document menu', async ({ page, request }) => {
  test.setTimeout(75_000);
  const suffix = randomUUID().slice(0, 8);
  const workspace = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const project = workspace.projects[0];
  const response = await request.post('/api/documents', { data: { title: `머리 메뉴 ${suffix}`, projectId: project.id, labels: [`정리 ${suffix}`] } });
  expect(response.status()).toBe(201);
  const document = await response.json() as DocPage;
  try {
    await page.goto(`/#/${project.id}/documents/${document.id}`);
    await waitCollaborationStarted(page);
    const header = page.locator('.docs-document-topbar');

    // Only the save state, favorite, panel and menu stay in the header; the rest are menu items.
    await expect(header.getByRole('button')).toHaveText(['', '', '']);
    await expect(header.getByRole('button', { name: '즐겨찾기 추가', exact: true })).toBeVisible();
    await expect(header.getByRole('button', { name: '정보 패널 열기', exact: true })).toBeVisible();
    for (const moved of ['문서 이동', '문서 복제', '검토·발행', '버전 기록', '문서 구독', '문서 내보내기']) {
      await expect(page.getByRole('button', { name: moved, exact: true })).toHaveCount(0);
    }
    // A healthy connection is announced, not shown as a bar; the header has the save state.
    await expect(page.locator('.docs-collaboration-bar')).toHaveClass(/is-quiet/);
    await expect(page.locator('.docs-save-state')).toHaveText('동기화됨');

    await documentMenuButton(page).click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem')).toHaveText([
      '문서 구독', '버전 기록', '검토·발행', '공간 홈으로 지정', '팀 템플릿으로 저장',
      '문서 이동', '문서 복제', '문서 순서 편집',
      'Markdown 내보내기', '문서 JSON 내보내기', '문서 트리 ZIP 내보내기',
      '참조 새로고침', '파일 첨부',
    ]);
    await expect(menu).toContainText('0자');
    await expect(menu).toContainText('작성 ');
    // Dialogs opened from the menu give focus back to the menu button.
    await menu.getByRole('menuitem', { name: '문서 이동', exact: true }).press('Enter');
    const move = page.getByRole('dialog', { name: '문서 이동', exact: true });
    await expect(move).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(move).toBeHidden();
    await expect(documentMenuButton(page)).toBeFocused();

    // The header is one thin line, like Notion and Docmost.
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(45);

    // Labels sit on the line under the title, like Notion's properties; nothing follows the body.
    const labelInput = page.getByRole('textbox', { name: '문서 라벨', exact: true });
    const titleBox = await page.getByRole('textbox', { name: '문서 제목', exact: true }).boundingBox();
    const authorBox = await page.locator('.docs-author-row').boundingBox();
    const editorBox = await page.locator('.docs-editor-wrap').boundingBox();
    const labelBox = await labelInput.boundingBox();
    expect(titleBox && labelBox && labelBox.y >= titleBox.y + titleBox.height - 1).toBe(true);
    expect(editorBox && labelBox && labelBox.y + labelBox.height <= editorBox.y + 1).toBe(true);
    expect(authorBox && labelBox && labelBox.y >= authorBox.y - 1 && labelBox.y + labelBox.height <= authorBox.y + authorBox.height + 1).toBe(true);
    await expect(page.locator('.docs-author-row').getByRole('list', { name: '문서에 적용한 라벨', exact: true })).toContainText(`정리 ${suffix}`);
    await expect(page.getByRole('button', { name: '라벨 추가', exact: true })).toHaveCount(0);
    await labelInput.fill(`추가 ${suffix}`);
    await expect(page.getByRole('button', { name: '라벨 추가', exact: true })).toBeVisible();
    await labelInput.fill('');

    // The formatting toolbar starts hidden, like Plane, and the choice is remembered.
    const insert = page.getByRole('button', { name: '블록 삽입', exact: true });
    await expect(insert).toHaveCount(0);
    await documentMenuButton(page).click();
    const toolbarItem = page.getByRole('menuitemcheckbox', { name: '고정 도구 모음', exact: true });
    await expect(toolbarItem).toHaveAttribute('aria-checked', 'false');
    await toolbarItem.click();
    await expect(insert).toBeVisible();
    await page.reload();
    await waitCollaborationStarted(page);
    await expect(insert).toBeVisible();
    await documentMenuButton(page).click();
    await expect(toolbarItem).toHaveAttribute('aria-checked', 'true');
    await toolbarItem.click();
    await expect(insert).toHaveCount(0);

    // Like Notion's "Full width", the body and its labels can use the whole column; the choice is remembered.
    const paper = page.locator('.docs-paper').first();
    const column = page.locator('main.docs-document');
    const narrow = (await paper.boundingBox())!.width;
    expect(narrow).toBeLessThanOrEqual(850);
    await documentMenuButton(page).click();
    const fullWidthItem = page.getByRole('menuitemcheckbox', { name: '전체 너비', exact: true });
    await expect(fullWidthItem).toHaveAttribute('aria-checked', 'false');
    await fullWidthItem.click();
    await expect.poll(async () => (await paper.boundingBox())!.width).toBeGreaterThan(narrow);
    expect(Math.abs((await paper.boundingBox())!.width - (await column.boundingBox())!.width)).toBeLessThanOrEqual(1);
    expect((await labelInput.boundingBox())!.x).toBeLessThan(labelBox!.x);
    await page.reload();
    await waitCollaborationStarted(page);
    await expect.poll(async () => (await paper.boundingBox())!.width).toBeGreaterThan(narrow);
    await documentMenuButton(page).click();
    await expect(fullWidthItem).toHaveAttribute('aria-checked', 'true');
    await fullWidthItem.click();
    await expect.poll(async () => (await paper.boundingBox())!.width).toBe(narrow);
  } finally {
    await request.delete(`/api/documents/${document.id}`);
  }
});

test('the document list sits in the expanded sidebar and returns beside the document when it collapses', async ({ page, request }) => {
  const workspace = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const project = workspace.projects[0];
  const response = await request.post('/api/documents', { data: { title: `사이드바 목록 ${randomUUID().slice(0, 8)}`, projectId: project.id } });
  expect(response.status()).toBe(201);
  const document = await response.json() as DocPage;
  try {
    await page.goto(`/#/${project.id}/documents/${document.id}`);
    const sidebar = page.locator('[data-slot="sidebar"].sidebar');
    const projectMenu = sidebar.getByRole('navigation', { name: `${project.name} 메뉴`, exact: true });
    const tree = page.getByRole('complementary', { name: '문서 목록', exact: true });
    await expect(projectMenu.getByRole('complementary', { name: '문서 목록', exact: true })).toBeVisible();
    await expect(page.locator('.docs-layout').getByRole('complementary', { name: '문서 목록', exact: true })).toHaveCount(0);
    await expect(tree.locator('.docs-tree-link[aria-current="page"]')).toContainText(document.title);
    // The search text belongs to the documents screen, so it survives the list moving.
    await tree.getByRole('textbox', { name: '문서 찾기', exact: true }).fill(document.title);
    await page.getByRole('button', { name: '사이드바 접기/펴기', exact: true }).click();
    await expect(page.locator('.docs-layout').getByRole('complementary', { name: '문서 목록', exact: true })).toBeVisible();
    await expect(tree.getByRole('textbox', { name: '문서 찾기', exact: true })).toHaveValue(document.title);
    await page.getByRole('button', { name: '사이드바 접기/펴기', exact: true }).click();
    await expect(projectMenu.getByRole('complementary', { name: '문서 목록', exact: true })).toBeVisible();
    // Other screens have no list in the sidebar.
    await projectMenu.getByRole('button', { name: '개요', exact: true }).click();
    await expect(tree).toHaveCount(0);
  } finally {
    await request.delete(`/api/documents/${document.id}`);
  }
});

test('the label filter opens from the document list search row', async ({ page, request }) => {
  const suffix = randomUUID().slice(0, 8);
  const workspace = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const project = workspace.projects[0];
  const response = await request.post('/api/documents', { data: { title: `라벨 필터 ${suffix}`, projectId: project.id, labels: [`필터 ${suffix}`] } });
  const document = await response.json() as DocPage;
  try {
    await page.goto(`/#/${project.id}/documents/${document.id}`);
    const tree = page.getByRole('complementary', { name: '문서 목록', exact: true });
    const filter = tree.getByRole('combobox', { name: '문서 라벨 필터', exact: true });
    const toggle = tree.getByRole('button', { name: '라벨 필터', exact: true });
    await expect(filter).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(filter).toBeVisible();
    await toggle.click();
    await expect(filter).toHaveCount(0);
    // The document header shows the location, so there are no breadcrumbs and the group has no tab bar.
    await expect(page.locator('.breadcrumbs')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '문서 화면', exact: true })).toHaveCount(0);
  } finally {
    await request.delete(`/api/documents/${document.id}`);
  }
});
