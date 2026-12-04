import type { Locator, Page } from '@playwright/test';

/** Header actions that live in the Gantt "···" menu instead of the always-visible toolbar. */
const toggles = new Set(['담당자 작업량', '프로젝트 간 작업량', '시간 배정']);

export const ganttMoreActions = (page: Page) => page.getByRole('button', { name: '간트 동작 더 보기', exact: true });
export const ganttExportMenu = (page: Page) => page.getByRole('button', { name: '내보내기', exact: true });

async function menuItem(page: Page, trigger: Locator, name: string, role: 'menuitem' | 'menuitemcheckbox'): Promise<Locator> {
  await trigger.click();
  const menu = page.getByRole('menu');
  await menu.waitFor();
  return menu.getByRole(role, { name, exact: true });
}

/** Opens the "간트 동작 더 보기" menu and returns the named item. */
export function ganttAction(page: Page, name: string) {
  return menuItem(page, ganttMoreActions(page), name, toggles.has(name) ? 'menuitemcheckbox' : 'menuitem');
}

/** Opens the "내보내기" menu and returns the named item. */
export function ganttExport(page: Page, name: '간트 위치 링크 복사' | '간트 HTML 내려받기' | '일정 편집용 TSV 내려받기') {
  return menuItem(page, ganttExportMenu(page), name, 'menuitem');
}

/** Expands the collapsed "이정표 · 기준선" row so its baseline and milestone controls are reachable. */
export async function openSchedulePlanning(page: Page) {
  const details = page.getByRole('region', { name: '이정표와 일정 기준선', exact: true }).locator('details.schedule-milestone-list');
  if (!await details.evaluate(element => (element as HTMLDetailsElement).open)) await details.locator('summary').click();
}
