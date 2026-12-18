import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { waitCollaborationStarted } from './document-save-helpers';
import type { DocPage, WorkspaceSnapshot } from '../../shared/types';

// Each test runs in a fresh browser context, so 'donefac.sidebar.v1' starts empty.
const STORAGE_KEY = 'donefac.sidebar.v1';
const sidebar = (page: Page) => page.locator('[data-slot="sidebar"].sidebar');
const container = (page: Page) => sidebar(page).locator('[data-slot="sidebar-container"]');
const trigger = (page: Page) => page.getByRole('button', { name: '사이드바 접기/펴기', exact: true });
const handle = (page: Page) => page.getByRole('separator', { name: '사이드바 너비 조절', exact: true });
const stored = (page: Page) => page.evaluate(key => localStorage.getItem(key), STORAGE_KEY);
const insetLeft = (page: Page) => page.locator('.workspace-content').evaluate(element => Math.round(element.getBoundingClientRect().left));
const containerWidth = (page: Page) => container(page).evaluate(element => Math.round(element.getBoundingClientRect().width));

async function firstProjectId(page: Page) {
  const workspace = await (await page.request.get('/api/workspace')).json() as WorkspaceSnapshot;
  expect(workspace.projects.length).toBeGreaterThan(0);
  return workspace.projects[0].id;
}

async function openIssues(page: Page) {
  const projectId = await firstProjectId(page);
  await page.goto(`/#/${projectId}/issues`);
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');
  await expect(page.locator('.workspace-content h1').first()).toBeVisible();
  return projectId;
}

/** Drags the resize handle horizontally by `dx` pixels from its center. */
async function drag(page: Page, dx: number) {
  const box = await handle(page).boundingBox();
  if (!box) throw new Error('resize handle is not visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  await page.mouse.up();
}

// Page headings are screen-reader only, so move focus out of any text entry directly.
const leaveTextEntry = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

test('트리거와 Ctrl+B로 사이드바를 아이콘으로 접고 새로고침 뒤에도 유지한다', async ({ page }) => {
  await openIssues(page);
  await expect.poll(() => insetLeft(page)).toBe(242);
  await expect(trigger(page)).toHaveAttribute('aria-expanded', 'true');

  await trigger(page).click();
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed');
  await expect(sidebar(page)).toHaveAttribute('data-collapsible', 'icon');
  await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => insetLeft(page)).toBe(48);
  await expect.poll(() => containerWidth(page)).toBe(48);
  // Labels stay as accessible names in icon mode; the tooltip shows them on hover.
  const teamOverview = sidebar(page).getByRole('navigation', { name: '워크스페이스', exact: true }).getByRole('button', { name: '팀 개요', exact: true });
  await expect(teamOverview).toBeVisible();
  await teamOverview.hover();
  await expect(page.getByRole('tooltip', { name: '팀 개요', exact: true })).toBeVisible();
  await expect.poll(() => stored(page)).toBe(JSON.stringify({ collapsed: true, width: 242 }));

  await page.reload();
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed');
  await expect.poll(() => insetLeft(page)).toBe(48);

  // Outside text entry, Ctrl+B toggles.
  await leaveTextEntry(page);
  await page.keyboard.press('Control+b');
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');
  await expect.poll(() => insetLeft(page)).toBe(242);
  await page.keyboard.press('Meta+b');
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed');
  await page.keyboard.press('Control+b');
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');
  await expect.poll(() => stored(page)).toBe(JSON.stringify({ collapsed: false, width: 242 }));
});

test('입력칸과 문서 편집기 안의 Ctrl+B는 사이드바를 접지 않고 편집기는 굵게 처리한다', async ({ page }) => {
  const projectId = await firstProjectId(page);
  const marker = `굵게 ${randomUUID().slice(0, 8)}`;
  const created = await page.request.post('/api/documents', { data: { projectId, title: `사이드바 단축키 검증 ${randomUUID()}` } });
  expect(created.status(), await created.text()).toBe(201);
  const document = await created.json() as DocPage;
  try {
    await page.goto(`/#/${projectId}/documents/${document.id}`);
    const title = page.getByRole('textbox', { name: '문서 제목', exact: true });
    await expect(title).toHaveValue(document.title);
    await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');

    await title.click();
    await page.keyboard.press('Control+b');
    await expect(title).toBeFocused();
    await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');

    await waitCollaborationStarted(page);
    const body = page.getByRole('textbox', { name: '공동 편집 문서 본문', exact: true });
    await body.click();
    await page.keyboard.press('Control+b');
    await page.keyboard.type(marker);
    await expect(body.locator('strong')).toHaveText(marker);
    await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');
    expect(await stored(page)).toBeNull();
  } finally {
    const removed = await page.request.delete(`/api/documents/${document.id}`);
    expect(removed.status(), await removed.text()).toBe(200);
    const { trashEntryId } = await removed.json() as { trashEntryId: string };
    expect((await page.request.delete(`/api/trash/${trashEntryId}`)).ok()).toBe(true);
  }
});

test('사이드바는 보조 랜드마크이고 대화상자가 열려 있으면 Ctrl+B를 무시한다', async ({ page }) => {
  await openIssues(page);
  await expect(page.getByRole('complementary', { name: '사이드바', exact: true })).toBeVisible();

  await leaveTextEntry(page);
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog', { name: '통합 검색', exact: true });
  await expect(search).toBeVisible();
  // Outside the search input, so only the open dialog keeps the shortcut from toggling.
  await search.getByRole('button', { name: '검색 닫기', exact: true }).focus();
  await page.keyboard.press('Control+b');
  await expect(search).toBeVisible();
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');
  expect(await stored(page)).toBeNull();
  await page.keyboard.press('Escape');
  await expect(search).toHaveCount(0);
  await leaveTextEntry(page);
  await page.keyboard.press('Control+b');
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed');
});

test('클릭 없이 끝난 끌기 뒤에도 손잡이의 다음 클릭은 사이드바를 접는다', async ({ page }) => {
  await openIssues(page);
  await page.evaluate(() => {
    window.addEventListener('pointerdown', event => { (window as unknown as { lastPointerId: number }).lastPointerId = event.pointerId; }, { capture: true });
  });
  const box = await handle(page).boundingBox();
  if (!box) throw new Error('resize handle is not visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y, { steps: 5 });
  // The browser cancels the drag (as when the pointer leaves the window): no click follows on the handle.
  await handle(page).evaluate(element => {
    const pointerId = (window as unknown as { lastPointerId: number }).lastPointerId;
    element.dispatchEvent(new PointerEvent('pointercancel', { pointerId, bubbles: true }));
  });
  await page.mouse.move(x + 400, y + 200);
  await page.mouse.up();
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '242');
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');

  await handle(page).click();
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed');
});

test('끌기는 200~360px로 제한하고 키보드로도 너비를 바꾸며 저장한다', async ({ page }) => {
  await openIssues(page);
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '242');
  await expect(handle(page)).toHaveAttribute('aria-valuemin', '200');
  await expect(handle(page)).toHaveAttribute('aria-valuemax', '360');

  await drag(page, 58);
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '300');
  await expect.poll(() => containerWidth(page)).toBe(300);
  await expect.poll(() => insetLeft(page)).toBe(300);
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');

  await drag(page, 600);
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '360');
  await expect.poll(() => containerWidth(page)).toBe(360);
  await expect.poll(() => stored(page)).toBe(JSON.stringify({ collapsed: false, width: 360 }));

  await drag(page, -600);
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '200');
  await expect.poll(() => containerWidth(page)).toBe(200);
  await expect.poll(() => insetLeft(page)).toBe(200);
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');

  await page.reload();
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '200');
  await expect.poll(() => containerWidth(page)).toBe(200);

  await handle(page).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '200');
  await page.keyboard.press('ArrowRight');
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '208');
  await page.keyboard.press('End');
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '360');
  await page.keyboard.press('ArrowRight');
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '360');
  await page.keyboard.press('Home');
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '200');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '216');
  await expect.poll(() => containerWidth(page)).toBe(216);
  await expect.poll(() => stored(page)).toBe(JSON.stringify({ collapsed: false, width: 216 }));

  // A click without movement collapses; resizing is disabled while collapsed and the width is kept.
  await handle(page).click();
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed');
  await expect(handle(page)).toHaveAttribute('aria-disabled', 'true');
  await handle(page).focus();
  await page.keyboard.press('End');
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '216');
  await expect.poll(() => insetLeft(page)).toBe(48);
  await page.keyboard.press('Enter');
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');
  await expect.poll(() => insetLeft(page)).toBe(216);
});

test('360px에서는 사이드바가 시트로 열리고 닫히며 폭 조절 손잡이가 없다', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const projectId = await firstProjectId(page);
  await page.goto(`/#/${projectId}/issues`);
  await expect(page.locator('.workspace-content h1').first()).toBeVisible();
  await expect(sidebar(page)).toHaveCount(0);
  await expect.poll(() => insetLeft(page)).toBe(0);
  const open = page.getByRole('button', { name: '메뉴 열기', exact: true });
  await expect(open).toBeVisible();
  await expect(trigger(page)).toHaveCount(0);

  await open.click();
  await expect(sidebar(page)).toBeVisible();
  await expect(sidebar(page)).toHaveClass(/is-open/u);
  await expect(sidebar(page)).toHaveAttribute('data-mobile', 'true');
  await expect(page.getByRole('dialog', { name: '메뉴', exact: true })).toBeVisible();
  await expect(handle(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(sidebar(page)).toHaveCount(0);
  await expect(open).toBeFocused();

  await open.click();
  await sidebar(page).getByRole('button', { name: '메뉴 닫기', exact: true }).click();
  await expect(sidebar(page)).toHaveCount(0);

  // Ctrl/⌘+K closes the modal menu sheet first, so the search dialog can take focus.
  await open.click();
  await expect(sidebar(page)).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(sidebar(page)).toHaveCount(0);
  const search = page.getByRole('dialog', { name: '통합 검색', exact: true });
  await expect(search).toBeVisible();
  await expect(search.getByRole('textbox', { name: '통합 검색어', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(search).toHaveCount(0);

  await open.click();
  await sidebar(page).locator('.project-navigation').getByRole('button', { name: '개요', exact: true }).click();
  await expect(sidebar(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => location.hash)).toBe(`#/${projectId}/overview`);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await stored(page)).toBeNull();
});
