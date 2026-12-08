import { expect, type Page } from '@playwright/test';

/* The document info panel (comments, links, history, files, origins) starts closed; open it when a check needs it. */
export async function openDocumentPanel(page: Page) {
  const details = page.getByRole('complementary', { name: '문서 상세 정보', exact: true });
  const toggle = page.getByRole('button', { name: /^정보 패널 (열기|닫기)$/ });
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  if (await toggle.getAttribute('aria-label') === '정보 패널 열기') await toggle.click();
  await expect(details).toBeVisible();
  return details;
}

export async function openDocumentPanelTab(page: Page, tab: '댓글' | '연결' | '이력' | '파일' | '원본 기록') {
  const details = await openDocumentPanel(page);
  await details.getByRole('button', { name: tab, exact: true }).click();
  return details;
}
