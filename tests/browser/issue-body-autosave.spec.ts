import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type APIResponse, type Locator, type Page } from '@playwright/test';
import type { Issue, WorkspaceSnapshot } from '../../shared/types';
import { signInAs } from './auth-helpers';

const restoredNotice = '저장하지 않은 본문을 복원했습니다';

async function read<T>(response: APIResponse, status = 200) {
  expect(response.status(), await response.text()).toBe(status);
  return await response.json() as T;
}

const workspace = async (request: APIRequestContext) => read<WorkspaceSnapshot>(await request.get('/api/workspace'));
const live = async (request: APIRequestContext, id: string) => (await workspace(request)).issues.find(value => value.id === id)!;

async function setup(page: Page, request: APIRequestContext, input: { description: string; descriptionFormat?: 'markdown' }) {
  const { projects: [project], users: [actor, peer] } = await workspace(request);
  const title = `자동 저장 ${randomUUID().slice(0, 8)}`;
  const issue = await read<Issue>(await request.post('/api/issues', { headers: { 'X-Actor-Id': actor.id }, data: {
    projectId: project.id, title, ...input,
  } }), 201);
  await signInAs(page, actor.id, { reload: false });
  return { issue, actor, peer: peer ?? actor };
}

async function removeIssue(request: APIRequestContext, issue: Pick<Issue, 'id'>) {
  const removed = await request.delete(`/api/issues/${issue.id}`);
  if (removed.ok()) await request.delete(`/api/trash/${(await removed.json()).trashEntryId}`);
}

/** The panel's name follows the saved title, so later steps find it by its title field. */
async function openIssue(page: Page, issue: Issue) {
  await page.goto(`/#/${issue.projectId}/issues?issue=${issue.id}`);
  await expect(page.getByRole('dialog', { name: issue.title, exact: true })).toBeVisible();
  return page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: '제목', exact: true }) });
}

/** Records the PATCH bodies the page sends for one issue. */
function recordPatches(page: Page, issue: Issue) {
  const sent: { at: number; body: Record<string, unknown> }[] = [];
  page.on('request', request => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname === `/api/issues/${issue.id}`) {
      sent.push({ at: Date.now(), body: JSON.parse(request.postData() ?? '{}') });
    }
  });
  return sent;
}

const saveStatus = (panel: Locator) => panel.getByRole('status').filter({ hasText: /^(저장 중…|마지막 저장|저장하지 못했습니다)/ });
const body = (panel: Locator) => panel.getByRole('textbox', { name: '본문', exact: true });

async function peerEdit(request: APIRequestContext, issueId: string, actorId: string, description: string, title?: string) {
  const current = await live(request, issueId);
  return read<Issue>(await request.patch(`/api/issues/${issueId}`, { headers: { 'X-Actor-Id': actorId },
    data: { expectedVersion: current.version, description, descriptionFormat: 'markdown', ...(title ? { title } : {}) } }));
}

test.describe('issue body autosave', () => {
  test('autosaves title and body after typing stops', async ({ page, request }) => {
    const { issue } = await setup(page, request, { description: '', descriptionFormat: 'markdown' });
    const patches = recordPatches(page, issue);
    try {
      const panel = await openIssue(page, issue);
      await expect(panel.getByRole('button', { name: '변경사항 저장' })).toHaveCount(0);
      const title = `${issue.title} 수정`;
      await panel.getByRole('textbox', { name: '제목', exact: true }).fill(title);
      await body(panel).click();
      await page.keyboard.type('입력을 멈추면 저장');
      const typedAt = Date.now();
      await page.waitForTimeout(1_500);
      await expect(saveStatus(panel)).toHaveText(/^마지막 저장 · /, { timeout: 10_000 });
      expect(patches.length).toBeGreaterThanOrEqual(1);
      expect(patches.length).toBeLessThanOrEqual(2);
      // Leaving the title field saves it at once; the body waits until typing stops.
      const bodyPatches = patches.filter(patch => 'description' in patch.body);
      expect(bodyPatches).toHaveLength(1);
      expect(bodyPatches[0].at).toBeGreaterThanOrEqual(typedAt + 500);
      const saved = await live(request, issue.id);
      expect(saved).toMatchObject({ title, description: '입력을 멈추면 저장', descriptionFormat: 'markdown' });

      await page.reload();
      const reopened = page.getByRole('dialog', { name: title, exact: true });
      await expect(reopened.getByRole('textbox', { name: '제목', exact: true })).toHaveValue(title);
      await expect(body(reopened)).toHaveText('입력을 멈추면 저장');
      await expect(reopened.getByText(restoredNotice)).toHaveCount(0);
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('opening a plain description sends no save', async ({ page, request }) => {
    const original = '*그대로* # 그대로';
    const { issue } = await setup(page, request, { description: original });
    const patches = recordPatches(page, issue);
    try {
      const panel = await openIssue(page, issue);
      await expect(body(panel)).toHaveText(original);
      await body(panel).click();
      await panel.getByRole('textbox', { name: '제목', exact: true }).click();
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await page.waitForTimeout(1_500);
      expect(patches).toEqual([]);
      expect(await live(request, issue.id)).toMatchObject({ description: original, version: issue.version });
      expect((await live(request, issue.id)).descriptionFormat ?? 'plain').toBe('plain');
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('restores unsaved body after reload', async ({ page, request }) => {
    const { issue } = await setup(page, request, { description: '처음 글', descriptionFormat: 'markdown' });
    const patches = recordPatches(page, issue);
    let mode: 'abort' | 'lose-response' | 'pass' = 'abort';
    await page.route(`**/api/issues/${issue.id}`, async route => {
      if (route.request().method() !== 'PATCH' || mode === 'pass') return route.fallback();
      if (mode === 'lose-response') await route.fetch();
      await route.abort('connectionreset');
    });
    page.on('dialog', dialog => void (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()));
    try {
      const panel = await openIssue(page, issue);
      await body(panel).getByText('처음 글', { exact: true }).click();
      await page.keyboard.press('End');
      await page.keyboard.type(' 복원할 내용');
      await expect(saveStatus(panel)).toHaveText(/^저장하지 못했습니다/, { timeout: 10_000 });
      expect(patches.length).toBeGreaterThanOrEqual(1);

      mode = 'lose-response';
      const before = patches.length;
      await page.reload();
      const reopened = page.getByRole('dialog', { name: issue.title, exact: true });
      await expect(reopened.getByText(restoredNotice)).toBeVisible();
      await expect(body(reopened)).toHaveText('처음 글 복원할 내용');
      // The restored draft is saved again; this time the server applies it but the answer is lost.
      await expect(saveStatus(reopened)).toHaveText(/^저장하지 못했습니다/, { timeout: 10_000 });
      await expect.poll(async () => (await live(request, issue.id)).description).toBe('처음 글 복원할 내용');
      const lost = patches.slice(before);
      expect(lost).toHaveLength(1);

      mode = 'pass';
      await saveStatus(reopened).getByRole('button', { name: '다시 시도', exact: true }).click();
      await expect(saveStatus(reopened)).toHaveText(/^마지막 저장 · /);
      const retried = patches.slice(before + 1);
      expect(retried).toHaveLength(1);
      expect(retried[0].body.requestId).toBeTruthy();
      expect(retried[0].body.requestId).toBe(lost[0].body.requestId);
      expect(await live(request, issue.id)).toMatchObject({ description: '처음 글 복원할 내용', version: issue.version + 1 });
      await expect(reopened.getByText(restoredNotice)).toBeVisible();
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await removeIssue(request, issue);
    }
  });

  test('same-field conflict keeps my text', async ({ page, request }) => {
    const { issue, peer } = await setup(page, request, { description: '원래 본문', descriptionFormat: 'markdown' });
    try {
      const panel = await openIssue(page, issue);
      await expect(body(panel)).toHaveText('원래 본문');
      await peerEdit(request, issue.id, peer.id, '동료 본문');

      await body(panel).getByText('원래 본문', { exact: true }).click();
      await page.keyboard.press('End');
      await page.keyboard.type(' 내 추가');
      const banner = panel.getByRole('alert').filter({ hasText: '다른 사람의 변경사항이 있습니다' });
      await expect(banner).toBeVisible({ timeout: 10_000 });
      await expect(body(panel)).toHaveText('원래 본문 내 추가');
      expect((await live(request, issue.id)).description).toBe('동료 본문');

      await banner.getByRole('button', { name: '내 내용으로 덮어쓰기', exact: true }).click();
      await expect(banner).toHaveCount(0);
      await expect.poll(async () => (await live(request, issue.id)).description).toBe('원래 본문 내 추가');
      await expect(saveStatus(panel)).toHaveText(/^마지막 저장 · /);

      await peerEdit(request, issue.id, peer.id, '동료 두 번째');
      await body(panel).getByText('원래 본문 내 추가', { exact: true }).click();
      await page.keyboard.press('End');
      await page.keyboard.type(' 또');
      await expect(banner).toBeVisible({ timeout: 10_000 });
      await expect(body(panel)).toHaveText('원래 본문 내 추가 또');
      await banner.getByRole('button', { name: '최신 내용 보기', exact: true }).click();
      await expect(banner).toHaveCount(0);
      await expect(body(panel)).toHaveText('동료 두 번째');
      await page.waitForTimeout(1_500);
      expect((await live(request, issue.id)).description).toBe('동료 두 번째');
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('a title edit keeps saving during a body conflict and survives showing the latest body', async ({ page, request }) => {
    const { issue, peer } = await setup(page, request, { description: '원래 본문', descriptionFormat: 'markdown' });
    try {
      const panel = await openIssue(page, issue);
      const title = panel.getByRole('textbox', { name: '제목', exact: true });
      await expect(body(panel)).toHaveText('원래 본문');
      await peerEdit(request, issue.id, peer.id, '동료 본문');

      await body(panel).getByText('원래 본문', { exact: true }).click();
      await page.keyboard.press('End');
      await page.keyboard.type(' 내 추가');
      const banner = panel.getByRole('alert').filter({ hasText: '다른 사람의 변경사항이 있습니다' });
      await expect(banner).toBeVisible({ timeout: 10_000 });
      await expect(banner).toContainText('내가 쓴 본문은 그대로 남아 있고');

      const myTitle = `${issue.title} 내 제목`;
      await title.fill(myTitle);
      // The title did not conflict, so it saves while the body waits for my choice.
      await expect.poll(async () => (await live(request, issue.id)).title, { timeout: 10_000 }).toBe(myTitle);
      await expect(banner).toBeVisible();
      await expect(body(panel)).toHaveText('원래 본문 내 추가');
      expect((await live(request, issue.id)).description).toBe('동료 본문');

      await banner.getByRole('button', { name: '최신 내용 보기', exact: true }).click();
      await expect(banner).toHaveCount(0);
      await expect(body(panel)).toHaveText('동료 본문');
      await expect(title).toHaveValue(myTitle);
      await page.waitForTimeout(1_500);
      expect(await live(request, issue.id)).toMatchObject({ title: myTitle, description: '동료 본문' });

      // Reopening restores nothing over the saved copy.
      await page.reload();
      const reopened = await openIssue(page, { ...issue, title: myTitle });
      await expect(reopened.getByRole('textbox', { name: '제목', exact: true })).toHaveValue(myTitle);
      await expect(body(reopened)).toHaveText('동료 본문');
      await expect(reopened.getByText(restoredNotice, { exact: true })).toHaveCount(0);
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('an unsaved title edit is kept when the latest body is shown', async ({ page, request }) => {
    const { issue, peer } = await setup(page, request, { description: '원래 본문', descriptionFormat: 'markdown' });
    try {
      const panel = await openIssue(page, issue);
      const title = panel.getByRole('textbox', { name: '제목', exact: true });
      await expect(body(panel)).toHaveText('원래 본문');
      await peerEdit(request, issue.id, peer.id, '동료 본문');
      await body(panel).getByText('원래 본문', { exact: true }).click();
      await page.keyboard.press('End');
      await page.keyboard.type(' 내 추가');
      const banner = panel.getByRole('alert').filter({ hasText: '다른 사람의 변경사항이 있습니다' });
      await expect(banner).toBeVisible({ timeout: 10_000 });
      // Choose right after typing the title, before its autosave runs.
      const myTitle = `${issue.title} 바로 고친 제목`;
      await title.fill(myTitle);
      await banner.getByRole('button', { name: '최신 내용 보기', exact: true }).click();
      await expect(banner).toHaveCount(0);
      await expect(body(panel)).toHaveText('동료 본문');
      await expect(title).toHaveValue(myTitle);
      await expect.poll(async () => (await live(request, issue.id)).title, { timeout: 10_000 }).toBe(myTitle);
      expect((await live(request, issue.id)).description).toBe('동료 본문');
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('while the body editor code loads, the title still saves and the body is neither lost nor saved', async ({ page, request }) => {
    const { issue } = await setup(page, request, { description: '불러오기 전 본문', descriptionFormat: 'markdown' });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(/\/src\/features\/IssueBodyEditor\.tsx(\?|$)/u, async route => { await held; await route.fallback(); });
    try {
      const patches = recordPatches(page, issue);
      await page.goto(`/#/${issue.projectId}/issues?issue=${issue.id}`);
      const panel = page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: '제목', exact: true }) });
      const loading = panel.getByRole('status', { name: '본문 편집기를 불러오는 중', exact: true });
      await expect(loading).toBeVisible();
      await expect(body(panel)).toHaveCount(0);
      const myTitle = `${issue.title} 불러오는 중 수정`;
      await panel.getByRole('textbox', { name: '제목', exact: true }).fill(myTitle);
      await expect.poll(async () => (await live(request, issue.id)).title, { timeout: 10_000 }).toBe(myTitle);

      release();
      await expect(body(panel)).toHaveText('불러오기 전 본문');
      await expect(loading).toHaveCount(0);
      await page.waitForTimeout(1_500);
      expect(patches.map(({ body: sent }) => Object.keys(sent).filter(key => key === 'title' || key === 'description'))).toEqual([['title']]);
      expect((await live(request, issue.id)).description).toBe('불러오기 전 본문');
    } finally {
      release();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await removeIssue(request, issue);
    }
  });

  test('closing while saving asks for confirmation', async ({ page, request }) => {
    const { issue } = await setup(page, request, { description: '', descriptionFormat: 'markdown' });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/api/issues/${issue.id}`, async route => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      await held;
      await route.fallback();
    });
    try {
      const panel = await openIssue(page, issue);
      await body(panel).click();
      await page.keyboard.type('닫기 전 저장');
      const asked: { type: string; message: string }[] = [];
      page.once('dialog', dialog => { asked.push({ type: dialog.type(), message: dialog.message() }); void dialog.dismiss(); });
      await panel.getByRole('button', { name: '업무 상세 닫기', exact: true }).click();
      await expect.poll(() => asked.length).toBe(1);
      expect(asked[0].type).toBe('confirm');
      expect(asked[0].message).toContain('저장하는 중');
      await expect(panel).toBeVisible();
      await expect(saveStatus(panel)).toHaveText('저장 중…');

      release();
      await expect(saveStatus(panel)).toHaveText(/^마지막 저장 · /);
      const unexpected: string[] = [];
      page.on('dialog', dialog => { unexpected.push(dialog.message()); void dialog.dismiss(); });
      // Escape first leaves the editor, then closes the panel.
      await body(panel).click();
      await page.keyboard.press('Escape');
      await expect(body(panel)).not.toBeFocused();
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      expect(unexpected).toEqual([]);
      expect((await live(request, issue.id)).description).toBe('닫기 전 저장');
    } finally {
      release();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await removeIssue(request, issue);
    }
  });

  test('overwriting with my body keeps a colleague\'s new title', async ({ page, request }) => {
    const { issue, peer } = await setup(page, request, { description: '원래 본문', descriptionFormat: 'markdown' });
    try {
      const panel = await openIssue(page, issue);
      await expect(body(panel)).toHaveText('원래 본문');
      const peerTitle = `${issue.title} 동료 제목`;
      await peerEdit(request, issue.id, peer.id, '동료 본문', peerTitle);

      await body(panel).getByText('원래 본문', { exact: true }).click();
      await page.keyboard.press('End');
      await page.keyboard.type(' 내 글');
      const banner = panel.getByRole('alert').filter({ hasText: '다른 사람의 변경사항이 있습니다' });
      await expect(banner).toBeVisible({ timeout: 10_000 });
      await banner.getByRole('button', { name: '내 내용으로 덮어쓰기', exact: true }).click();
      await expect(banner).toHaveCount(0);
      await expect.poll(async () => (await live(request, issue.id)).description).toBe('원래 본문 내 글');
      expect((await live(request, issue.id)).title).toBe(peerTitle);
      await expect(panel.getByRole('textbox', { name: '제목', exact: true })).toHaveValue(peerTitle);
    } finally {
      await removeIssue(request, issue);
    }
  });

  test('an unconfirmed body save does not trap the panel', async ({ page, request }) => {
    const { issue } = await setup(page, request, { description: '', descriptionFormat: 'markdown' });
    let abort = true;
    await page.route(`**/api/issues/${issue.id}`, async route => {
      if (route.request().method() !== 'PATCH' || !abort) return route.fallback();
      await route.abort('connectionreset');
    });
    try {
      const panel = await openIssue(page, issue);
      await body(panel).click();
      await page.keyboard.type('확인 못 한 본문');
      await expect(saveStatus(panel)).toHaveText(/^저장하지 못했습니다/, { timeout: 10_000 });
      // A property change waits behind the unconfirmed body save instead of spinning forever.
      const properties = panel.getByRole('region', { name: '업무 속성', exact: true });
      await properties.getByRole('button', { name: '우선순위: 보통', exact: true }).click();
      await page.getByRole('dialog', { name: '우선순위 선택', exact: true }).getByRole('button', { name: '높음', exact: true }).click();
      await expect(properties.getByRole('img', { name: '우선순위 저장 대기 중', exact: true })).toBeVisible();
      await expect(properties.getByLabel('우선순위 저장 중', { exact: true })).toHaveCount(0);

      const asked: string[] = [];
      page.once('dialog', dialog => { asked.push(dialog.message()); void dialog.accept(); });
      await panel.getByRole('button', { name: '업무 상세 닫기', exact: true }).click();
      await expect(panel).toHaveCount(0);
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('저장하지 못한 제목·본문');
    } finally {
      abort = false;
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await removeIssue(request, issue);
    }
  });
});
