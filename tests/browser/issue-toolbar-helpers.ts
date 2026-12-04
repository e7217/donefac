import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The issue list toolbar keeps its filters in the "필터" panel, sort, board grouping, 순서 편집 and saved views in
 * the "보기" panel, and less frequent actions (refresh, backlog, paste, Jira import, CSV) in the "···" menu.
 * The panels stay mounted while closed; these helpers open them only when needed.
 */

async function expand(page: Page, name: '필터' | '보기') {
  const trigger = page.getByRole('button', { name, exact: true });
  await expect(trigger).toBeVisible();
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  return page.getByRole('region', { name: name === '필터' ? '업무 필터' : '업무 보기 설정', exact: true });
}

/** Opens the filter panel (상태·담당자·요청자·유형·GitLab, 우선순위·라벨, 필드, 계획·일정 필터). */
export const openIssueFilters = (page: Page): Promise<Locator> => expand(page, '필터');

/** Opens the view panel (보드 그룹, 순서 편집, 업무 정렬, 저장된 업무 보기). */
export const openIssueDisplay = (page: Page): Promise<Locator> => expand(page, '보기');

/** Opens the "···" menu and returns the named menu item. */
export async function issueListMenuItem(page: Page, name: string | RegExp) {
  // The open menu hides the rest of the page from the accessibility tree, trigger included.
  const trigger = page.getByRole('button', { name: '업무 목록 동작 더 보기', exact: true, includeHidden: true });
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  return page.getByRole('menuitem', { name, ...(typeof name === 'string' ? { exact: true } : {}) });
}

/** Chooses a "···" menu action such as 업무 새로고침, 업무 붙여넣기, 현재 목록 CSV. */
export async function chooseIssueListAction(page: Page, name: string | RegExp) {
  await (await issueListMenuItem(page, name)).click();
}
