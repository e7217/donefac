import { expect, type Locator, type Page } from '@playwright/test';
import type { SchedulePasteApplyResult, SchedulePastePreview, ScheduleRowEditInput } from '../../shared/types';

export const linkPreviewPath = '/api/schedule/row-edit/preview';
export const linkApplyPath = '/api/schedule/row-edit/apply';

export async function reviewGanttLink(page: Page, dialog: Locator) {
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === linkPreviewPath && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: '연결 미리보기', exact: true }).click();
  const response = await pending;
  expect(response.status(), await response.text()).toBe(200);
  return { preview: await response.json() as SchedulePastePreview, input: response.request().postDataJSON() as ScheduleRowEditInput };
}

export async function applyGanttLink(page: Page, dialog: Locator) {
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === linkApplyPath && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: '검토한 연결 적용', exact: true }).click();
  const response = await pending;
  expect(response.status(), await response.text()).toBe(200);
  return await response.json() as SchedulePasteApplyResult;
}

/** Pressing Tab, then Shift+Tab, past every control wraps inside `dialog` and never reaches the chart or a review behind it. */
export async function expectTabContained(page: Page, dialog: Locator) {
  const focusInside = () => dialog.evaluate(node => node.contains(document.activeElement));
  await expect.poll(focusInside).toBe(true);
  const tabbable = await dialog.evaluate(node => Array.from(node.querySelectorAll<HTMLElement>('*'))
    .filter(element => element.tabIndex >= 0 && !(element as HTMLButtonElement).disabled && element.checkVisibility()).length);
  expect(tabbable).toBeGreaterThan(1);
  for (const key of ['Tab', 'Shift+Tab']) for (let step = 0; step < tabbable + 2; step += 1) {
    await page.keyboard.press(key);
    expect(await focusInside(), `${key} #${step + 1} left the dialog`).toBe(true);
  }
}
