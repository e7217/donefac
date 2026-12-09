import { expect, type Page, type Route } from '@playwright/test';

/**
 * Documents save on their own: the body syncs through collaboration and the
 * title/properties are saved about a second after the last change.
 */
export const documentSaveState = (page: Page) => page.locator('.docs-save-state');

/** Waits until nothing is waiting to be saved, in either the manual or the collaborative editor. */
export async function waitDocumentSaved(page: Page, timeout = 10_000) {
  await expect(documentSaveState(page)).toHaveText(/^\s*(저장됨|동기화됨)$/, { timeout });
}

/** Waits for the automatic start of collaboration on an opened document. */
export async function waitCollaborationStarted(page: Page) {
  // The collaboration status is announced, not shown, while connected (#26).
  await expect(page.locator('.docs-collaboration-state')).toHaveText('서버에 동기화됨');
  await expect(documentSaveState(page)).toHaveText('동기화됨');
}

/**
 * Keeps documents opened by this page in the manual editor, as when the server
 * cannot start collaboration. The manual editor still saves automatically.
 */
const refusedStarts = new WeakMap<Page, number>();

export async function blockCollaborationStart(page: Page) {
  refusedStarts.set(page, 0);
  await page.route('**/api/documents/*/collaboration/enable', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '검사에서 공동 편집 시작을 막았습니다.' }) });
    refusedStarts.set(page, (refusedStarts.get(page) ?? 0) + 1);
  });
}

/** After `blockCollaborationStart`, waits until the refused start leaves the manual editor writable. */
export async function waitManualEditor(page: Page) {
  await expect.poll(() => refusedStarts.get(page) ?? 0).toBeGreaterThan(0);
  await expect(page.locator('.docs-prose[contenteditable="true"]')).toBeVisible();
  await expect(documentSaveState(page)).toHaveText(/^\s*(저장됨|저장 대기)$/);
}

/**
 * Holds the automatic saves (PATCH) of one document until `release`, so a test
 * can change the server copy while an edit is waiting to be saved.
 */
export async function holdDocumentSaves(page: Page, documentId: string) {
  const held: Route[] = [];
  let holding = true;
  await page.route(`**/api/documents/${documentId}`, async route => {
    if (route.request().method() !== 'PATCH' || !holding) return route.fallback();
    held.push(route);
  });
  return {
    count: () => held.length,
    release: async () => { holding = false; for (const route of held.splice(0)) await route.fallback(); },
  };
}

/** Waits until an opened document is ready to edit: collaboration started, or the manual editor after a refused start. */
export async function waitDocumentEditable(page: Page) {
  if (refusedStarts.has(page)) await waitManualEditor(page);
  else await waitCollaborationStarted(page);
}

/** Makes the automatic saves of one document fail (as when the server is unreachable) until `restore`. */
export async function failDocumentSaves(page: Page, documentId: string) {
  let failing = true;
  let failures = 0;
  await page.route(`**/api/documents/${documentId}`, async route => {
    if (route.request().method() !== 'PATCH' || !failing) return route.fallback();
    failures++;
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '검사에서 저장을 막았습니다.' }) });
  });
  return { count: () => failures, restore: () => { failing = false; } };
}
