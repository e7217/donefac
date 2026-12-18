import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { DocPage, Issue, WorkspaceMember, WorkspaceSnapshot } from '../../shared/types';
import { signInAs } from './auth-helpers';
import { chooseIssueListAction } from './issue-toolbar-helpers';

test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, storageState: { cookies: [], origins: [] } });

async function workspace(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const result = await request.get('/api/workspace');
  expect(result.ok()).toBeTruthy();
  return result.json();
}

async function remove(request: APIRequestContext, path: string) {
  const result = await request.delete(path);
  expect(result.ok()).toBeTruthy();
  const { trashEntryId } = await result.json();
  if (trashEntryId) expect((await request.delete(`/api/trash/${trashEntryId}`)).ok()).toBeTruthy();
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
}

test('좁은 본문에서 업무 생성 버튼과 두 줄 목록, 상세 제목, 주간 간트와 일정 편집을 사용한다', async ({ page, request }) => {
  const project = (await workspace(request)).projects[0];
  const title = '합성 일정 ' + randomUUID();
  const result = await request.post('/api/issues', { data: { projectId: project.id, title } });
  expect(result.status()).toBe(201);
  const issue = await result.json() as Issue;
  try {
    await page.addInitScript(() => localStorage.setItem('donefac.sidebar.v1', JSON.stringify({ width: 360, collapsed: false })));
    await page.goto(`/#/${project.id}/issues`);
    const create = page.getByRole('button', { name: '업무 만들기', exact: true });
    const row = page.locator(`.issue-table [data-issue-id="${issue.id}"]`);
    for (const width of [920, 768, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(create).toBeInViewport({ ratio: 1 });
      await expect(row).toHaveCSS('display', 'grid');
      await expect(row.locator('.person-cell')).toBeVisible();
      await expect(row.locator('.end-cell')).toBeVisible();
      await fits(page);
    }
    await chooseIssueListAction(page, '업무 검색');
    await page.getByRole('textbox', { name: '업무 검색' }).fill(title);
    await row.locator('.issue-title-button').click();
    const panel = page.getByRole('dialog', { name: title });
    await expect(panel.getByRole('textbox', { name: '제목', exact: true })).toHaveValue(title);
    await expect(panel.locator('.issue-panel-title')).toContainText('저장됨');
    await panel.getByRole('button', { name: '업무 상세 닫기' }).click();
    await page.goto(`/#/${project.id}/gantt`);
    const weekly = page.getByRole('region', { name: '주간 간트' });
    const days = weekly.locator('time');
    await expect(days).toHaveCount(7);
    const first = await days.first().getAttribute('datetime');
    await weekly.getByRole('button', { name: '다음 주' }).click();
    await expect(days.first()).not.toHaveAttribute('datetime', first!);
    await weekly.getByRole('button', { name: '오늘' }).click();
    await expect(days.first()).toHaveAttribute('datetime', first!);
    const add = weekly.getByRole('button', { name: '업무 추가', exact: true });
    await add.click();
    await expect(page.getByLabel('추가할 업무 제목')).toBeFocused();
    await page.getByRole('button', { name: '간트 업무 추가 닫기' }).click();
    await expect(add).toBeFocused();
    await weekly.getByRole('button', { name: /^미정/ }).click();
    await fits(page);
    const schedule = weekly.getByRole('button', { name: new RegExp(issue.key + ' 일정과 연결 편집') });
    await schedule.click();
    await expect(page.getByRole('dialog', { name: '업무 일정과 연결 편집' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(schedule).toBeFocused();
    await weekly.getByRole('button', { name: '간트 동작 더 보기' }).click();
    await page.getByRole('menuitem', { name: '상세 간트 · 일정 편집' }).click();
    await expect(page.locator('.gantt-scroll')).toBeVisible();
    await page.reload();
    await expect(page.locator('.gantt-scroll')).toBeVisible();
    await page.getByRole('button', { name: '주간 간트', exact: true }).click();
    await expect(weekly).toBeVisible();
  } finally {
    await remove(request, `/api/issues/${issue.id}`);
  }
});

test('문서 목록을 열고 닫아도 저장 상태와 본문을 유지한다', async ({ page, request }) => {
  const project = (await workspace(request)).projects[0];
  const title = '합성 문서 ' + randomUUID();
  const result = await request.post('/api/documents', { data: { projectId: project.id, title } });
  expect(result.status()).toBe(201);
  const doc = await result.json() as DocPage;
  try {
    await page.goto(`/#/${project.id}/documents/${doc.id}`);
    const button = page.getByRole('button', { name: '문서 목록', exact: true });
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.docs-save-state')).toBeVisible();
    await button.click();
    await expect(page.getByPlaceholder('문서 찾기')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused();
    await expect(page.locator('.docs-tree')).toBeHidden();
    await expect(page.locator('.docs-save-state')).toBeVisible();
    await fits(page);
  } finally {
    await remove(request, `/api/documents/${doc.id}`);
  }
});

test('백업 도구는 관리자에게만 보이고 팀원에게는 관리자 이름을 안내한다', async ({ page, request }) => {
  const data = await workspace(request);
  await signInAs(page, data.users[0].id, { reload: false });
  const response = await page.request.get('/api/workspace-members');
  expect(response.ok()).toBeTruthy();
  const members = await response.json() as WorkspaceMember[];
  const admin = members.find(member => member.role === 'admin' && !member.disabledAt)!;
  const member = members.find(member => member.role === 'member' && !member.disabledAt)!;
  await signInAs(page, member.userId, { reload: false });
  await page.goto(`/#/${data.projects[0].id}/settings?section=data`);
  await expect(page.getByText('관리자만 백업을 관리할 수 있습니다.')).toBeVisible();
  await expect(page.getByText('관리자 · ' + data.users.find(user => user.id === admin.userId)!.name, { exact: false })).toBeVisible();
  const backup = page.getByRole('button', { name: '전체 데이터 내보내기' });
  await expect(backup).toHaveCount(0);
  await expect(page.getByLabel('백업 가져오기', { exact: true })).toHaveCount(0);
  await signInAs(page, admin.userId);
  await expect(backup).toBeVisible();
});
