import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { reservationLocalDateTime } from '../../shared/time-reservations';
import type { Issue, Project, WorkspaceSnapshot } from '../../shared/types';

const shiftedDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
const shortDate = (date: string) => `${Number(date.slice(5, 7))}.${Number(date.slice(8, 10))}`;

async function createProject(request: APIRequestContext, prefix: string) {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase();
  const response = await request.post('/api/projects', { data: { key: `${prefix}${suffix}`, name: `합성 개요 ${prefix} ${suffix}` } });
  expect(response.status(), await response.text()).toBe(201);
  return await response.json() as Project;
}

test('프로젝트 개요가 실제 일정을 보여 주고 지표 카드가 같은 업무 목록으로 이어진다', async ({ page, request }) => {
  test.setTimeout(60_000);
  const { users: [actor] } = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  await page.addInitScript(actorId => localStorage.setItem('donefac.actor', actorId), actor.id);
  const today = reservationLocalDateTime(new Date().toISOString()).slice(0, 10);
  const key = randomUUID().slice(0, 8);
  const issues: Issue[] = [];
  const createIssue = async (projectId: string, title: string, fields: Partial<Issue> = {}) => {
    const response = await request.post('/api/issues', { data: { projectId, title: `${title} ${key}`, ...fields } });
    expect(response.status(), await response.text()).toBe(201);
    const issue = await response.json() as Issue;
    issues.push(issue);
    return issue;
  };

  try {
    const project = await createProject(request, 'OV');
    const later = await createIssue(project.id, '다음 주 배포 준비', { startDate: shiftedDate(today, 1), endDate: shiftedDate(today, 3) });
    const late = await createIssue(project.id, '지난 검증', { status: 'in_progress', startDate: shiftedDate(today, -6), endDate: shiftedDate(today, -2) });
    const dueToday = await createIssue(project.id, '오늘 종료 회의록', { endDate: today });
    await createIssue(project.id, '끝난 지난 업무', { status: 'done', startDate: shiftedDate(today, -9), endDate: shiftedDate(today, -8) });
    await createIssue(project.id, '날짜 없는 업무');

    await page.goto(`/#/${project.id}/overview`);
    const metrics = page.getByRole('navigation', { name: '업무 현황', exact: true });
    const total = metrics.getByRole('link', { name: /^전체 업무 5개/ });
    const open = metrics.getByRole('link', { name: /^열린 업무 4개/ });
    const overdue = metrics.getByRole('link', { name: /^종료일 지남 1개/ });
    await expect(total).toHaveAttribute('href', `#/${project.id}/issues`);
    await expect(open).toHaveAttribute('href', `#/${project.id}/teamoverview?teamProject=${project.id}&teamQueue=open`);
    await expect(overdue).toHaveAttribute('href', `#/${project.id}/teamoverview?teamProject=${project.id}&teamQueue=overdue`);
    await expect(metrics.getByRole('link', { name: /^프로젝트 문서 0개, 아직 문서 없음/ })).toHaveAttribute('href', `#/${project.id}/documents`);

    // The schedule card lists real dated work, nearest deadline first, and states timing in words.
    await expect(page.getByText('업무를 일정에 연결해보세요')).toHaveCount(0);
    await expect(page.getByText('일정 있는 열린 업무 3개 · 종료일 지남 1개 · 일정 미정 2개', { exact: true })).toBeVisible();
    const upcoming = page.getByRole('list', { name: '다가오는 일정', exact: true }).getByRole('listitem');
    await expect(upcoming).toHaveCount(3);
    await expect(upcoming.nth(0)).toContainText(late.title);
    await expect(upcoming.nth(0)).toContainText(`${shortDate(late.startDate!)} – ${shortDate(late.endDate!)}`);
    await expect(upcoming.nth(0)).toContainText('2일 지남');
    await expect(upcoming.nth(1)).toContainText(dueToday.title);
    await expect(upcoming.nth(1)).toContainText('오늘 종료');
    await expect(upcoming.nth(2)).toContainText(later.title);
    await expect(upcoming.nth(2)).toContainText('3일 남음');

    // Keyboard focus reaches the metric link and opens the matching queue.
    await overdue.focus();
    await expect(overdue).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(url => url.hash === `#/${project.id}/teamoverview?teamProject=${project.id}&teamQueue=overdue`);
    const queue = page.getByRole('region', { name: '종료일 지남', exact: true });
    await expect(queue.getByRole('listitem').filter({ hasText: late.title })).toBeVisible();
    await expect(queue.getByRole('listitem')).toHaveCount(1);
    await page.goBack();
    await expect(page).toHaveURL(url => url.hash === `#/${project.id}/overview`);
    await page.getByRole('button', { name: /간트에서 일정 보기/ }).click();
    await expect(page).toHaveURL(url => url.hash.startsWith(`#/${project.id}/gantt`));

    const empty = await createProject(request, 'OE');
    await createIssue(empty.id, '아직 날짜 없는 업무');
    await page.setViewportSize({ width: 375, height: 812 });
    // A fresh load, so the workspace snapshot already knows the new project.
    await page.goto('about:blank');
    await page.goto(`/#/${empty.id}/overview`);
    await expect(page.getByText('아직 날짜가 있는 업무가 없습니다.', { exact: true })).toBeVisible();
    await expect(page.getByRole('list', { name: '다가오는 일정', exact: true })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '업무 현황', exact: true }).getByRole('link', { name: /^종료일 지남 0개, 종료일이 지난 업무 없음/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  } finally {
    for (const issue of issues.reverse()) {
      const removed = await request.delete(`/api/issues/${issue.id}`);
      if (removed.ok()) {
        const { trashEntryId } = await removed.json() as { trashEntryId: string };
        await request.delete(`/api/trash/${trashEntryId}`);
      }
    }
  }
});
