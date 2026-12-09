import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { DocPage, WorkspaceSnapshot } from '../../shared/types';
import { documentMenuButton, runDocumentMenuAction } from './document-editor-helpers';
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
    for (const moved of ['문서 이동', '문서 복제', '검토·발행', '버전 기록', '저장본 읽기', '문서 구독', '문서 내보내기']) {
      await expect(page.getByRole('button', { name: moved, exact: true })).toHaveCount(0);
    }
    // A healthy connection is announced, not shown as a bar; the header has the save state.
    await expect(page.locator('.docs-collaboration-bar')).toHaveClass(/is-quiet/);
    await expect(page.locator('.docs-save-state')).toHaveText('동기화됨');

    await documentMenuButton(page).click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem')).toHaveText([
      '문서 구독', '저장본 읽기', '버전 기록', '검토·발행', '공간 홈으로 지정', '팀 템플릿으로 저장',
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

    // Labels sit under the body, like Confluence.
    const labelInput = page.getByRole('textbox', { name: '문서 라벨', exact: true });
    const editorBox = await page.locator('.docs-editor-wrap').boundingBox();
    const labelBox = await labelInput.boundingBox();
    expect(editorBox && labelBox && labelBox.y > editorBox.y + editorBox.height - 1).toBe(true);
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

    // Reading mode keeps the way back to editing in the header.
    await runDocumentMenuAction(page, '저장본 읽기');
    await expect(page.getByRole('article', { name: '저장본 읽기', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '편집으로 돌아가기', exact: true })).toBeVisible();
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
    // The top location shows a group named like its tab once.
    await expect(page.locator('.breadcrumbs')).toHaveText(new RegExp(`^워크스페이스${project.name}문서$`, 'u'));
  } finally {
    await request.delete(`/api/documents/${document.id}`);
  }
});
