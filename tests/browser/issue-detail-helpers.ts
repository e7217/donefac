import { expect, type Locator, type Page } from '@playwright/test';

/** Shared steps for the issue detail overlay: properties save at once, title and body autosave. */

export type IssueActivityTabName = '댓글' | '변경 이력' | '작업 시간' | '시간 배정' | '원본 기록';

/** Text autosave waits this long after typing stops (`TEXT_AUTOSAVE_DELAY_MS` in IssuePanel). */
const TEXT_AUTOSAVE_DELAY_MS = 1_000;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The title/body save line under the body: "저장 중…", "마지막 저장 · …" or "저장하지 못했습니다". */
export const issueSaveStatus = (panel: Locator) =>
  panel.getByRole('status').filter({ hasText: /^(저장 중…|마지막 저장|저장하지 못했습니다|이미지를 올린 뒤 저장합니다)/ });

/** The properties list; expands it first when it is folded into summary chips (always so at narrow widths). */
export async function issueProperties(panel: Locator) {
  const properties = panel.getByRole('region', { name: '업무 속성', exact: true });
  const expand = panel.getByRole('button', { name: '속성 펴기', exact: true });
  await expect(properties.or(expand).first()).toBeVisible();
  if (await expand.isVisible()) await expand.click();
  await expect(properties).toBeVisible();
  return properties;
}

/** The property value button, whose accessible name is "<속성>: <값>". */
export const issuePropertyButton = (properties: Locator, name: string) =>
  properties.getByRole('button', { name: new RegExp(`^${escapeRegExp(name)}: `) });

/** The value button of property `name`, opening "속성 더 보기" when the property is one of the extra ones. */
export async function revealIssueProperty(panel: Locator, name: string) {
  const properties = await issueProperties(panel);
  const button = issuePropertyButton(properties, name);
  if (!await button.count()) {
    const more = properties.getByRole('button', { name: '속성 더 보기', exact: true });
    if (await more.count()) await more.click();
  }
  await expect(button).toBeVisible();
  return button;
}

/**
 * Opens the property `name`, picks or enters `value`, and waits until the immediate save has
 * been answered and the row shows no saving spinner or failure. Pass '' to clear a date or field.
 * Choices that open a further step (required fields for a status, a schedule review for dates)
 * are not handled here; drive those directly.
 */
export async function setIssueProperty(panel: Locator, name: string, value: string): Promise<void> {
  const page = panel.page();
  const properties = await issueProperties(panel);
  const button = await revealIssueProperty(panel, name);
  const saved = page.waitForResponse(response => response.request().method() === 'PATCH' &&
    /^\/api\/issues\/[^/]+$/.test(new URL(response.url()).pathname));
  await button.click();
  const picker = page.getByRole('dialog', { name: `${name} 선택`, exact: true });
  await expect(picker).toBeVisible();
  const option = picker.getByRole('button', { name: value || '지우기', exact: true });
  const select = picker.getByRole('combobox');
  const checkbox = picker.getByRole('checkbox', { name: value, exact: true });
  if (value && await option.count()) await option.click();
  else if (!value) await option.click();
  else if (await select.count()) await select.first().selectOption({ label: value });
  else if (await checkbox.count()) await checkbox.click();
  else {
    await picker.getByLabel(name, { exact: true }).fill(value);
    await picker.getByRole('button', { name: '적용', exact: true }).click();
  }
  const response = await saved;
  expect(response.ok(), `${name} 저장 응답 ${response.status()}`).toBe(true);
  await expect(properties.getByLabel(`${name} 저장 중`, { exact: true })).toHaveCount(0);
  await expect(properties.getByRole('alert')).toHaveCount(0);
  if (value) await expect(button).toHaveAccessibleName(new RegExp(`^${escapeRegExp(name)}: .*${escapeRegExp(value)}`));
  await expect(picker).toHaveCount(0);
}

/** Replaces the body with `text` in the rich editor ("본문") or the Markdown source ("본문 Markdown"). Does not wait for the save. */
export async function editIssueBody(panel: Locator, text: string): Promise<void> {
  const page = panel.page();
  const source = panel.getByRole('textbox', { name: '본문 Markdown', exact: true });
  if (await source.isVisible()) {
    await source.fill(text);
    return;
  }
  const editor = panel.getByRole('textbox', { name: '본문', exact: true });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  if (text) await page.keyboard.insertText(text);
  else await page.keyboard.press('Backspace');
}

/**
 * Waits until title and body autosave has settled: the status line reads "마지막 저장 · …" and still
 * does after the autosave delay, so an edit typed just before this call is saved too.
 */
export async function waitIssueSaved(panel: Locator): Promise<void> {
  const page = panel.page();
  const status = issueSaveStatus(panel);
  await expect(async () => {
    await expect(status).toHaveText(/^마지막 저장 · /, { timeout: 1_000 });
    await page.waitForTimeout(TEXT_AUTOSAVE_DELAY_MS + 300);
    await expect(status).toHaveText(/^마지막 저장 · /, { timeout: 0 });
  }).toPass({ timeout: 20_000 });
}

/** Opens one of the activity tabs under the body (댓글 is the default). */
export async function openActivityTab(panel: Locator, tab: IssueActivityTabName): Promise<void> {
  const trigger = panel.getByRole('tablist', { name: '활동', exact: true }).getByRole('tab', { name: tab, exact: true });
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-selected', 'true');
}

/** The issue detail dialog, found by its title field so it stays found after the title is saved (its name follows the saved title). */
export const issueDialog = (page: Page) =>
  page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: '제목', exact: true }) });

/** The GitLab section; when it is hidden because the issue has no GitLab activity yet, starts it from "업무 동작 더 보기". */
export async function revealGitlabSection(panel: Locator) {
  const gitlab = panel.getByRole('region', { name: 'GitLab', exact: true });
  if (!await gitlab.isVisible()) {
    await panel.getByRole('button', { name: '업무 동작 더 보기', exact: true }).click();
    await panel.page().getByRole('menuitem', { name: 'GitLab 연결', exact: true }).click();
  }
  await expect(gitlab).toBeVisible();
  return gitlab;
}
