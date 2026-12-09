import { expect, type Page } from '@playwright/test';

/* Blocks beyond basic formatting are in the toolbar's '블록 삽입' menu (#14). */
export type DocumentInsertItem = '링크' | '표' | '이미지 URL' | '2단 구역' | '3단 구역' | '접기 블록' | '안내 상자' | '상태 배지' | '본문 목차' |
  '업무 참조' | '업무 목록' | '업무 현황' | '문서 참조' | '문서 포함' | '문서 버전 포함' | '발췌 구역' | '발췌 포함' |
  '라벨별 문서 목록' | '하위 문서 목록' | '문서 속성' | '문서 속성 보고서';

export async function insertDocumentBlock(page: Page, item: DocumentInsertItem) {
  await page.getByRole('button', { name: '블록 삽입', exact: true }).click();
  const menuItem = page.getByRole('menuitem', { name: item, exact: true });
  await expect(menuItem).toBeVisible();
  await menuItem.click();
}

/* Less frequent editing actions are in the toolbar's '편집 동작 더 보기' menu (#14). */
export type DocumentEditAction = '참조 새로고침' | '접기 블록 모두 펼치기' | '접기 블록 해제' | '파일 첨부';

export async function runDocumentEditAction(page: Page, action: DocumentEditAction) {
  await page.getByRole('button', { name: '편집 동작 더 보기', exact: true }).click();
  const menuItem = page.getByRole('menuitem', { name: action, exact: true });
  await expect(menuItem).toBeVisible();
  await menuItem.click();
}

export const documentEditAction = (page: Page, action: DocumentEditAction) => ({
  menuItem: page.getByRole('menuitem', { name: action, exact: true }),
  open: () => page.getByRole('button', { name: '편집 동작 더 보기', exact: true }).click(),
});

/*
 * The editor's own caret: the text of the block holding it and the offset in that block.
 * ProseMirror learns about a click or a script-set DOM selection from the browser's `selectionchange` event, which Chrome
 * queues behind input events. A key sent right after a click can therefore act on the previous caret, so wait for this first.
 */
export function editorCaret(page: Page, editorSelector = '.docs-live-prose') {
  return page.evaluate(selector => {
    const host = document.querySelector(selector) as (Element & { editor?: { state: { selection: { $head: { parent: { textContent: string }; parentOffset: number } } } } }) | null;
    const head = host?.editor?.state.selection.$head;
    return head ? { block: head.parent.textContent, offset: head.parentOffset } : null;
  }, editorSelector);
}

/* Document actions people rarely need are in the header's '문서 메뉴' (⋯) like Docmost's page menu (#26). */
export type DocumentMenuAction = '문서 구독' | '문서 구독 해제' | '저장본 읽기' | '저장본 새로고침' | '읽기 링크 복사' | '버전 기록' | '검토·발행' |
  '공간 홈으로 지정' | '공간 홈 해제' | '팀 템플릿으로 저장' | '문서 이동' | '문서 복제' | '문서 순서 편집' |
  'Markdown 내보내기' | '문서 JSON 내보내기' | '문서 트리 ZIP 내보내기' | '참조 새로고침' | '파일 첨부';

export const documentMenuButton = (page: Page) => page.getByRole('button', { name: '문서 메뉴', exact: true });

/* The menu item, for checks that look at it (enabled, name) before choosing it. Call `open` first. */
export const documentMenuItem = (page: Page, action: DocumentMenuAction) => ({
  menuItem: page.getByRole('menuitem', { name: action, exact: true }),
  open: () => documentMenuButton(page).click(),
});

export async function runDocumentMenuAction(page: Page, action: DocumentMenuAction) {
  await documentMenuButton(page).click();
  const menuItem = page.getByRole('menuitem', { name: action, exact: true });
  await expect(menuItem).toBeEnabled();
  await menuItem.click();
}

/* Opens the document menu, checks the item, and closes the menu again. */
export async function expectDocumentMenuItem(page: Page, action: DocumentMenuAction, state: 'enabled' | 'disabled' | 'absent' = 'enabled') {
  await documentMenuButton(page).click();
  const menuItem = page.getByRole('menuitem', { name: action, exact: true });
  if (state === 'absent') await expect(menuItem).toHaveCount(0);
  else if (state === 'enabled') await expect(menuItem).toBeEnabled();
  else await expect(menuItem).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(menuItem).toHaveCount(0);
}
