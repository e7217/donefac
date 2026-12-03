import { expect, type Locator, type Page } from '@playwright/test';

/** Pressing Tab, then Shift+Tab, past every control wraps inside `dialog` and never reaches the chart behind it. */
export async function expectScheduleDialogTabContained(page: Page, dialog: Locator) {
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
