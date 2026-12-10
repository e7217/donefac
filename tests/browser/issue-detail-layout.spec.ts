import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type APIResponse, type Page } from '@playwright/test';
import type { Issue, TrashPage, WorkspaceSnapshot } from '../../shared/types';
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

async function createIssue(request: APIRequestContext, title: string) {
  const { projects: [project], users: [actor] } = await workspace(request);
  const issue = await read<Issue>(await request.post('/api/issues', { data: { projectId: project.id, title } }), 201);
  return { issue, actor };
}

async function openIssue(page: Page, issue: Issue, actorId: string, query = '') {
  await signInAs(page, actorId, { reload: false });
  await page.goto(`/#/${issue.projectId}/issues?issue=${issue.id}${query}`);
  const panel = page.getByRole('dialog', { name: issue.title, exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

test.describe('issue detail layout', () => {
  test('empty sections are hidden until started', async ({ page, request }) => {
    const { issue, actor } = await createIssue(request, `빈 섹션 숨김 ${randomUUID().slice(0, 8)}`);
    try {
      const panel = await openIssue(page, issue, actor.id);
      const actions = panel.getByRole('toolbar', { name: '업무 기능', exact: true });
      for (const name of ['하위 업무 추가', '업무 관계 추가', '의존성 추가', '문서 연결', '첨부']) {
        await expect(actions.getByRole('button', { name, exact: true })).toBeVisible();
      }
      // Old top tabs and the bottom danger zone are gone.
      await expect(panel.getByRole('button', { name: '상세 정보', exact: true })).toHaveCount(0);
      await expect(panel.getByRole('button', { name: '업무 삭제', exact: true })).toHaveCount(0);
      // Wait for self-loading sections to settle before checking they stay hidden.
      await expect(panel.getByRole('tab', { name: '댓글', exact: true })).toHaveAttribute('aria-selected', 'true');
      await page.waitForLoadState('networkidle');
      for (const name of ['업무 의존성', '하위 업무', '업무 관계', '연결된 문서', 'GitLab', 'GitLab 상태 자동화 기록', '첨부파일']) {
        await expect(panel.getByRole('region', { name, exact: true })).toHaveCount(0);
      }

      await actions.getByRole('button', { name: '하위 업무 추가', exact: true }).click();
      const childDialog = page.getByRole('dialog', { name: '하위 업무 만들기', exact: true });
      await expect(childDialog).toBeVisible();
      await expect(childDialog.getByRole('textbox', { name: '업무 제목', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(childDialog).toHaveCount(0);
      await expect(panel.getByRole('region', { name: '하위 업무', exact: true })).toBeVisible();

      await actions.getByRole('button', { name: '업무 관계 추가', exact: true }).click();
      const relations = panel.getByRole('region', { name: '업무 관계', exact: true });
      await expect(relations).toBeVisible();
      await expect(relations.getByRole('searchbox', { name: '연결할 업무 검색', exact: true })).toBeFocused();

      await actions.getByRole('button', { name: '문서 연결', exact: true }).click();
      const documents = panel.getByRole('region', { name: '연결된 문서', exact: true });
      await expect(documents).toBeVisible();
      await expect(documents.getByRole('searchbox')).toBeFocused();

      const chooser = page.waitForEvent('filechooser');
      await actions.getByRole('button', { name: '첨부', exact: true }).click();
      await chooser;
      await expect(panel.getByRole('region', { name: '첨부파일', exact: true })).toBeVisible();
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('activity tabs keep drafts', async ({ page, request }) => {
    const { issue, actor } = await createIssue(request, `활동 탭 초안 ${randomUUID().slice(0, 8)}`);
    try {
      const panel = await openIssue(page, issue, actor.id);
      const activity = panel.getByRole('tablist', { name: '활동', exact: true });
      await expect(activity.getByRole('tab')).toHaveText(['댓글', '변경 이력', '작업 시간', '시간 배정', '원본 기록']);
      const comment = panel.getByRole('textbox', { name: '댓글 내용', exact: true });
      await comment.fill('탭을 옮겨도 남는 댓글 초안');
      await activity.getByRole('tab', { name: '변경 이력', exact: true }).click();
      await expect(panel.getByRole('region', { name: 'Donefac 변경 이력', exact: true })).toBeVisible();
      await expect(comment).toBeHidden();
      await activity.getByRole('tab', { name: '작업 시간', exact: true }).click();
      const worklogNote = panel.getByRole('textbox', { name: '작업 기록 내용', exact: true });
      await worklogNote.fill('탭을 옮겨도 남는 작업 기록 초안');
      // Switching tabs no longer asks to discard the worklog draft.
      page.on('dialog', dialog => { throw new Error(`unexpected dialog: ${dialog.message()}`); });
      await activity.getByRole('tab', { name: '댓글', exact: true }).click();
      await expect(comment).toHaveValue('탭을 옮겨도 남는 댓글 초안');
      await expect(worklogNote).toBeHidden();
      await activity.getByRole('tab', { name: '작업 시간', exact: true }).click();
      await expect(worklogNote).toHaveValue('탭을 옮겨도 남는 작업 기록 초안');
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('more menu moves issue to trash', async ({ page, request }) => {
    const { issue, actor } = await createIssue(request, `더보기 휴지통 ${randomUUID().slice(0, 8)}`);
    let archived = false;
    try {
      const panel = await openIssue(page, issue, actor.id);
      const more = panel.getByRole('button', { name: '업무 동작 더 보기', exact: true });
      await more.click();
      await page.getByRole('menuitem', { name: '휴지통으로 이동', exact: true }).click();
      const confirm = panel.getByRole('alertdialog', { name: `${issue.key} 업무를 휴지통으로 옮길까요?`, exact: true });
      await expect(confirm).toBeVisible();
      await confirm.getByRole('button', { name: '취소', exact: true }).click();
      await expect(confirm).toHaveCount(0);
      await expect(more).toBeFocused();

      await more.click();
      await page.getByRole('menuitem', { name: '휴지통으로 이동', exact: true }).click();
      const removed = page.waitForResponse(response => response.request().method() === 'DELETE' && new URL(response.url()).pathname === `/api/issues/${issue.id}`);
      await confirm.getByRole('button', { name: '휴지통으로 이동', exact: true }).click();
      const response = await removed;
      expect(response.status(), await response.text()).toBe(200);
      archived = true;
      await expect(panel).toHaveCount(0);
      const trash = await read<TrashPage>(await request.get('/api/trash'));
      const entry = trash.items.find(item => item.resourceId === issue.id);
      expect(entry).toBeDefined();
      await request.delete(`/api/trash/${entry!.id}`);
    } finally {
      if (!archived) await removeIssue(request, issue);
    }
  });

  test('a draft in a hidden tab is named before moving or trashing', async ({ page, request }) => {
    const { projects } = await workspace(request);
    expect(projects.length).toBeGreaterThan(1);
    const { issue, actor } = await createIssue(request, `숨은 탭 초안 ${randomUUID().slice(0, 8)}`);
    try {
      const panel = await openIssue(page, issue, actor.id);
      const activity = panel.getByRole('tablist', { name: '활동', exact: true });
      await activity.getByRole('tab', { name: '작업 시간', exact: true }).click();
      await panel.getByRole('textbox', { name: '작업 기록 내용', exact: true }).fill('숨은 탭에 남은 작업 기록');
      await activity.getByRole('tab', { name: '댓글', exact: true }).click();

      const more = panel.getByRole('button', { name: '업무 동작 더 보기', exact: true });
      await more.click();
      await page.getByRole('menuitem', { name: '프로젝트 이동', exact: true }).click();
      const move = page.getByRole('dialog', { name: '프로젝트 이동', exact: true });
      await expect(move.getByRole('status').filter({ hasText: '작업 시간 기록' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(move).toBeHidden();

      await more.click();
      await page.getByRole('menuitem', { name: '휴지통으로 이동', exact: true }).click();
      const confirm = panel.getByRole('alertdialog', { name: `${issue.key} 업무를 휴지통으로 옮길까요?`, exact: true });
      await expect(confirm).toContainText('작성 중인 작업 시간 기록도 사라집니다.');
      await confirm.getByRole('button', { name: '취소', exact: true }).click();
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('gitlab query opens gitlab section', async ({ page, request }) => {
    const { issue, actor } = await createIssue(request, `GitLab 주소 열기 ${randomUUID().slice(0, 8)}`);
    try {
      const panel = await openIssue(page, issue, actor.id, `&gitlabActivity=${encodeURIComponent(`missing-${randomUUID()}`)}`);
      const gitlab = panel.getByRole('region', { name: 'GitLab', exact: true });
      await expect(gitlab).toBeVisible();
      await expect(gitlab.getByText('선택한 GitLab 활동을 이 티켓에서 찾을 수 없습니다.', { exact: true })).toBeVisible();
      await expect(gitlab.getByRole('heading', { name: /^GitLab/u })).toBeFocused();
      await expect(gitlab.getByRole('heading', { name: /^GitLab/u })).toBeInViewport();
    } finally {
      await removeIssue(request, issue);
    }
  });
});
