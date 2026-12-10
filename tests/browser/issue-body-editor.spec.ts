import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type APIResponse, type Locator, type Page } from '@playwright/test';
import type { AttachmentHead, Issue, WorkspaceSnapshot } from '../../shared/types';
import { signInAs } from './auth-helpers';

// Runs once the editor is wired into the issue panel with autosave (Task 7).
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=', 'base64');
const notice = '이 설명은 원문 형식을 보존하기 위해 Markdown으로 편집합니다.';

async function read<T>(response: Pick<APIResponse, 'status' | 'text' | 'json'>, status = 200) {
  expect(response.status(), await response.text()).toBe(status);
  return await response.json() as T;
}

async function setup(page: Page, request: APIRequestContext, description: string, descriptionFormat?: 'markdown') {
  const { projects: [project], users: [actor] } = await read<WorkspaceSnapshot>(await request.get('/api/workspace'));
  const headers = { 'X-Actor-Id': actor.id };
  const title = `본문 편집기 ${randomUUID().slice(0, 8)}`;
  const issue = await read<Issue>(await request.post('/api/issues', { headers, data: {
    projectId: project.id, title, description, ...(descriptionFormat ? { descriptionFormat } : {}),
  } }), 201);
  await signInAs(page, actor.id, { reload: false });
  return { project, headers, issue };
}

async function savedIssue(request: APIRequestContext, id: string) {
  const { issues } = await read<WorkspaceSnapshot>(await request.get('/api/workspace'));
  return issues.find(issue => issue.id === id);
}

async function cleanup(request: APIRequestContext, headers: Record<string, string>, id: string) {
  const attachments = await request.get(`/api/attachments?resourceType=issue&resourceId=${id}`);
  if (attachments.ok()) {
    for (const attachment of await attachments.json() as AttachmentHead[]) {
      const removed = await request.delete(`/api/attachments/${attachment.id}`, { headers });
      if (removed.ok()) await request.delete(`/api/trash/${(await removed.json() as { trashItemId: string }).trashItemId}`, { headers });
    }
  }
  const removed = await request.delete(`/api/issues/${id}`, { headers });
  if (removed.ok()) await request.delete(`/api/trash/${(await removed.json() as { trashEntryId: string }).trashEntryId}`, { headers });
}

async function openIssue(page: Page, projectId: string, issue: Issue) {
  await page.goto(`/#/${projectId}/issues?issue=${issue.id}`);
  const details = page.getByRole('dialog', { name: issue.title, exact: true });
  await expect(details).toBeVisible();
  return details;
}

function issuePatches(page: Page, id: string) {
  const sent: { at: number; body: string }[] = [];
  page.on('request', sent_ => {
    if (sent_.method() === 'PATCH' && new URL(sent_.url()).pathname === `/api/issues/${id}`) sent.push({ at: Date.now(), body: sent_.postData() ?? '' });
  });
  return sent;
}

async function pasteImage(editor: Locator, filename: string) {
  await editor.evaluate((element, { filename, bytes }) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([Uint8Array.from(bytes)], filename, { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, { filename, bytes: Array.from(png) });
}

test.describe('issue body editor', () => {
  test('markdown shortcuts format as you type', async ({ page, request }) => {
    const { project, headers, issue } = await setup(page, request, '');
    try {
      const details = await openIssue(page, project.id, issue);
      const editor = details.getByRole('textbox', { name: '본문', exact: true });
      await editor.click();
      await page.keyboard.type('## 절');
      await expect(editor.locator('h2')).toHaveText('절');
      await page.keyboard.press('Enter');
      await page.keyboard.type('- 항목');
      await expect(editor.locator('ul li')).toHaveText('항목');
      await expect.poll(async () => (await savedIssue(request, issue.id))?.description, { timeout: 15_000 }).toBe('## 절\n\n- 항목');
      expect((await savedIssue(request, issue.id))?.descriptionFormat).toBe('markdown');
    } finally {
      await cleanup(request, headers, issue.id);
    }
  });

  test('checklist input rule after a bullet list stays in the rich editor', async ({ page, request }) => {
    const { project, headers, issue } = await setup(page, request, '');
    try {
      const details = await openIssue(page, project.id, issue);
      const editor = details.getByRole('textbox', { name: '본문', exact: true });
      await editor.click();
      await page.keyboard.type('- 항목');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type('[ ] 할 일');
      await expect(editor.locator('ul[data-type="taskList"] li > div')).toHaveText('할 일');
      await expect(editor.locator('ul:not([data-type]) > li')).toHaveText('항목');
      await expect.poll(async () => (await savedIssue(request, issue.id))?.description, { timeout: 15_000 }).toBe('- 항목\n\n* [ ] 할 일');

      await page.reload();
      const reopened = page.getByRole('dialog', { name: issue.title, exact: true });
      const reopenedEditor = reopened.getByRole('textbox', { name: '본문', exact: true });
      await expect(reopenedEditor.locator('ul[data-type="taskList"] li > div')).toHaveText('할 일');
      await expect(reopenedEditor.locator('ul:not([data-type]) > li')).toHaveText('항목');
      await expect(reopened.getByText(notice, { exact: true })).toHaveCount(0);
    } finally {
      await cleanup(request, headers, issue.id);
    }
  });

  test('defers autosave until pasted image upload finishes', async ({ page, request }) => {
    const { project, headers, issue } = await setup(page, request, '앞 글', 'markdown');
    const patches = issuePatches(page, issue.id);
    let uploadDoneAt = Number.POSITIVE_INFINITY;
    await page.route('**/api/attachments?*', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      await new Promise(resolve => setTimeout(resolve, 1_500));
      const response = await route.fetch();
      uploadDoneAt = Date.now();
      await route.fulfill({ response });
    });
    try {
      const details = await openIssue(page, project.id, issue);
      const editor = details.getByRole('textbox', { name: '본문', exact: true });
      await editor.getByText('앞 글', { exact: true }).click();
      await page.keyboard.press('End');
      await pasteImage(editor, `body-image-${randomUUID().slice(0, 6)}.png`);
      await expect(editor.locator('[data-uploading]')).toBeVisible();
      await page.keyboard.type('추가 글');
      await expect(editor.locator('[data-uploading]')).toHaveCount(0, { timeout: 15_000 });
      await expect(editor.locator('img[src*="/content?inline=1"]')).toBeVisible();
      await expect.poll(async () => (await savedIssue(request, issue.id))?.description, { timeout: 15_000 })
        .toMatch(/^앞 글\n\n!\[[^\]]*\]\(\/api\/attachments\/[0-9a-f-]{36}\/content\?inline=1\)\n\n추가 글$/);
      expect(patches.filter(patch => patch.at < uploadDoneAt)).toEqual([]);
      expect(patches.some(patch => patch.body.includes('/content?inline=1)') && patch.body.includes('추가 글'))).toBe(true);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await cleanup(request, headers, issue.id);
    }
  });

  test('failed upload never saves a broken image', async ({ page, request }) => {
    const { project, headers, issue } = await setup(page, request, '실패 전 글', 'markdown');
    const patches = issuePatches(page, issue.id);
    await page.route('**/api/attachments?*', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '합성 업로드 실패' }) });
    });
    try {
      const details = await openIssue(page, project.id, issue);
      const editor = details.getByRole('textbox', { name: '본문', exact: true });
      await editor.getByText('실패 전 글', { exact: true }).click();
      await page.keyboard.press('End');
      await pasteImage(editor, 'broken-image.png');
      const failed = editor.locator('[data-upload-error]');
      await expect(failed).toBeVisible();
      await expect(failed.getByRole('button', { name: '다시 시도', exact: true })).toBeVisible();
      await expect(failed.getByRole('button', { name: '삭제', exact: true })).toBeVisible();
      await page.keyboard.type('실패 후 글');
      await expect.poll(async () => (await savedIssue(request, issue.id))?.description, { timeout: 15_000 }).toBe('실패 전 글\n\n실패 후 글');
      expect(patches.every(patch => !patch.body.includes('/api/attachments/') && !patch.body.includes('blob:'))).toBe(true);

      await failed.getByRole('button', { name: '삭제', exact: true }).click();
      await expect(editor.locator('[data-upload-error]')).toHaveCount(0);
      expect((await savedIssue(request, issue.id))?.description).not.toContain('/api/attachments/');
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await cleanup(request, headers, issue.id);
    }
  });

  test('non-canonical markdown opens in source mode', async ({ page, request }) => {
    const { project, headers, issue } = await setup(page, request, '* 별표 목록', 'markdown');
    const patches = issuePatches(page, issue.id);
    try {
      const details = await openIssue(page, project.id, issue);
      await expect(details.getByText(notice, { exact: true })).toBeVisible();
      await expect(details.getByRole('textbox', { name: '본문 Markdown', exact: true })).toHaveValue('* 별표 목록');
      await expect(details.getByRole('button', { name: '서식 편집기로 바꾸기', exact: true })).toBeVisible();
      await expect(details.getByRole('textbox', { name: '본문', exact: true })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(details).toHaveCount(0);
      await page.waitForTimeout(1_500);
      expect(patches).toEqual([]);
      expect(await savedIssue(request, issue.id)).toMatchObject({ description: '* 별표 목록', descriptionFormat: 'markdown', version: issue.version });
    } finally {
      await cleanup(request, headers, issue.id);
    }
  });
});
