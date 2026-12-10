import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type APIResponse, type Locator, type Page } from '@playwright/test';
import type { Issue, WorkspaceSnapshot } from '../../shared/types';
import { signInAs } from './auth-helpers';

async function read<T>(response: APIResponse, status = 200) {
  expect(response.status(), await response.text()).toBe(status);
  return await response.json() as T;
}

const workspace = async (request: APIRequestContext) => read<WorkspaceSnapshot>(await request.get('/api/workspace'));

async function removeIssue(request: APIRequestContext, issue: Pick<Issue, 'id'>) {
  const removed = await request.delete(`/api/issues/${issue.id}`);
  if (removed.ok()) await request.delete(`/api/trash/${(await removed.json()).trashEntryId}`);
}

async function dragBy(page: Page, handle: Locator, dx: number) {
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 4 });
  await page.mouse.move(x + dx, y, { steps: 4 });
  await page.mouse.up();
}

const width = async (locator: Locator) => Math.round((await locator.boundingBox())!.width);

test.describe('issue panel resize', () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test('drags the panel and properties edges, resets on double-click and remembers widths', async ({ page, request }) => {
    const { projects: [project], users: [actor] } = await workspace(request);
    const issue = await read<Issue>(await request.post('/api/issues', { data: {
      projectId: project.id, title: `패널 너비 ${randomUUID().slice(0, 8)}`,
    } }), 201);
    try {
      await signInAs(page, actor.id, { reload: false });
      await page.goto(`/#/${issue.projectId}/issues?issue=${issue.id}`);
      const panel = page.getByRole('dialog', { name: issue.title, exact: true });
      await expect(panel).toBeVisible();
      const panelHandle = panel.getByRole('separator', { name: '업무 상세 너비 조절', exact: true });
      const propertiesHandle = panel.getByRole('separator', { name: '속성 열 너비 조절', exact: true });
      const properties = panel.getByRole('region', { name: '업무 속성', exact: true });
      await expect(panelHandle).toHaveAttribute('aria-valuenow', '1200');
      expect(await width(panel)).toBe(1200);

      await dragBy(page, panelHandle, 200);
      await expect.poll(() => width(panel)).toBe(1000);
      await expect(panelHandle).toHaveAttribute('aria-valuenow', '1000');
      await expect(panel).toBeVisible();

      await dragBy(page, propertiesHandle, -60);
      await expect(propertiesHandle).toHaveAttribute('aria-valuenow', '320');
      await expect(properties).toBeVisible();

      await propertiesHandle.focus();
      await page.keyboard.press('ArrowRight');
      await expect(propertiesHandle).toHaveAttribute('aria-valuenow', '304');

      await page.reload();
      const reopened = page.getByRole('dialog', { name: issue.title, exact: true });
      await expect.poll(() => width(reopened)).toBe(1000);
      await expect(reopened.getByRole('separator', { name: '속성 열 너비 조절', exact: true })).toHaveAttribute('aria-valuenow', '304');

      await reopened.getByRole('separator', { name: '업무 상세 너비 조절', exact: true }).dblclick();
      await expect.poll(() => width(reopened)).toBe(1200);
      await reopened.getByRole('separator', { name: '속성 열 너비 조절', exact: true }).dblclick();
      await expect(reopened.getByRole('separator', { name: '속성 열 너비 조절', exact: true })).toHaveAttribute('aria-valuenow', '260');
      expect(await page.evaluate(() => localStorage.getItem('donefac.issue-panel-layout.v1'))).toBeNull();
    } finally {
      await removeIssue(request, issue);
    }
  });
});
