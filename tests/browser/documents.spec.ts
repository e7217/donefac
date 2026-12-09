import { randomUUID } from 'node:crypto';
import { test as base, expect, type APIRequestContext, type Dialog, type Page, type Route } from '@playwright/test';
import { documentSectionHash } from '../../shared/document-sections';
import { documentRevisionLabel } from '../../shared/document-revision-label';
import type { Comment, DocPage, DocRevision, DocumentPublicationView, Issue, RichContent, WorkspaceSnapshot } from '../../shared/types';
import { issueDialog, issueSaveStatus, waitIssueSaved } from './issue-detail-helpers';
import { openDocumentPanel, openDocumentPanelTab } from './document-panel-helpers';
import { insertDocumentBlock, expectDocumentMenuItem } from './document-editor-helpers';
import { blockCollaborationStart, documentSaveState, failDocumentSaves, holdDocumentSaves, waitCollaborationStarted, waitDocumentEditable, waitDocumentSaved, waitManualEditor } from './document-save-helpers';

const richParagraph = (text: string): RichContent => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

type DocumentFixture = {
  document: DocPage;
  requests: APIRequestContext;
  initialText: string;
};

// This context belongs to the fixture, rather than page.request. Its teardown can
// remove synthetic records even after a test timeout has closed the browser page.
const test = base.extend<{ syntheticDocument: DocumentFixture }>({
  syntheticDocument: [async ({ playwright, baseURL }, provideFixture, testInfo) => {
    const requests = await playwright.request.newContext({ baseURL });
    const prefix = `문서 회귀 검증 ${randomUUID()}`;
    const initialText = '합성 원본 문서입니다. 실제 팀 자료를 사용하지 않습니다.';
    let created: DocPage | undefined;
    try {
      const workspaceResponse = await requests.get('/api/workspace', { timeout: 10_000 });
      expect(workspaceResponse.ok()).toBeTruthy();
      const workspace = await workspaceResponse.json() as WorkspaceSnapshot;
      expect(workspace.projects.length).toBeGreaterThan(0);
      const response = await requests.post('/api/documents', {
        timeout: 10_000,
        data: { projectId: workspace.projects[0].id, title: prefix, content: richParagraph(initialText) },
      });
      expect(response.status()).toBe(201);
      created = await response.json() as DocPage;
      await provideFixture({ document: created, requests, initialText });
    } finally {
      try {
        const response = await requests.get('/api/workspace', { timeout: 5_000 });
        const workspace = response.ok() ? await response.json() as WorkspaceSnapshot : undefined;
        // The unique prefix also catches a recovery copy if the UI timed out
        // immediately after the server created it, before the response was read.
        const ids = new Set(workspace?.documents.filter(document => document.title.startsWith(prefix)).map(document => document.id));
        if (created) ids.add(created.id);
        const failures: string[] = [];
        for (const id of ids) {
          const deletion = await requests.delete(`/api/documents/${id}`, { timeout: 5_000 });
          if (!deletion.ok() && deletion.status() !== 404) failures.push(`${id}: ${deletion.status()}`);
        }
        if (failures.length) {
          await testInfo.attach('document-cleanup-failures', { body: failures.join('\n'), contentType: 'text/plain' });
          throw new Error(`합성 문서를 정리하지 못했습니다: ${failures.join(', ')}`);
        }
      } finally { await requests.dispose(); }
    }
  }, { timeout: 30_000 }],
});

async function openDocument(page: Page, document: DocPage) {
  await page.goto(`/#/${document.projectId}/documents/${document.id}`);
  await expect(page.getByRole('textbox', { name: '문서 제목', exact: true })).toHaveValue(document.title);
  await expect(page.locator('.docs-prose')).toBeVisible();
  await waitDocumentEditable(page);
}

const issuesNavigation = (page: Page) => page.locator('.project-navigation').getByRole('button', { name: /^업무(?: \d+)?$/ });

async function loseFirstSaveResponse(page: Page, path: string) {
  const attempts: unknown[] = [];
  await page.route(`**${path}`, async route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    attempts.push(route.request().postDataJSON());
    if (attempts.length !== 1) return route.continue();
    const saved = await route.fetch();
    expect(saved.status()).toBe(200);
    await route.abort('failed');
  });
  return attempts;
}

test('360px 문서 저장 응답이 끊기면 같은 요청을 다시 확인하고 새 제목 입력을 남긴다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  await page.setViewportSize({ width: 360, height: 820 });
  await blockCollaborationStart(page);
  await openDocument(page, document);
  await waitManualEditor(page);
  const title = page.getByRole('textbox', { name: '문서 제목', exact: true });
  const editor = page.locator('.docs-prose');
  const editorText = '응답이 끊기기 전에 저장한 본문';
  const originalSaveTitle = `${document.title} 저장한 제목`;
  const laterTitle = `${document.title} 이어서 작성한 제목`;
  const attempts = await loseFirstSaveResponse(page, `/api/documents/${document.id}`);
  await title.fill(originalSaveTitle);
  await editor.fill(editorText);
  // The automatic save sends the edit; its response is lost.
  const recover = page.getByRole('button', { name: '저장 결과 다시 확인', exact: true });
  await expect(recover).toBeVisible();
  await expect(documentSaveState(page)).toHaveText('저장 결과 미확인');
  await title.fill(laterTitle);
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(title).toHaveValue(laterTitle);

  const confirming = page.waitForResponse(response => response.url().endsWith(`/api/documents/${document.id}`) && response.request().method() === 'PATCH');
  await recover.click();
  expect((await confirming).status()).toBe(200);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[0]).toMatchObject({ requestId: expect.any(String), expectedVersion: document.version });
  await expect(recover).toHaveCount(0);
  await expect(title).toHaveValue(laterTitle);
  await expect(editor).toHaveText(editorText);

  // The title typed while the result was unknown is saved next, on its own.
  await waitDocumentSaved(page);
  expect(attempts).toHaveLength(3);
  expect(attempts[2]).toMatchObject({ expectedVersion: document.version + 1, title: laterTitle });
  const revisions = await (await requests.get(`/api/documents/${document.id}/revisions`)).json() as DocRevision[];
  expect(revisions.map(revision => [revision.version, revision.title])).toEqual([
    [document.version + 2, laterTitle], [document.version + 1, originalSaveTitle], [document.version, document.title],
  ]);
  const { documents } = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  expect(documents.find(page => page.id === document.id)).toMatchObject({
    version: document.version + 2, title: laterTitle, plainText: editorText,
  });
});

test('수동 문서의 저장 결과를 확인한 뒤 그 사이 시작된 공동 편집에 연결한다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  const path = `/api/documents/${document.id}`;
  const { users } = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  const peer = users.find(user => user.id !== document.authorId);
  expect(peer).toBeDefined();
  await blockCollaborationStart(page);
  await openDocument(page, document);
  await waitManualEditor(page);
  const attempts = await loseFirstSaveResponse(page, path);
  const editorText = '공동 편집을 시작하기 전에 먼저 저장한 본문';
  await page.locator('.docs-prose').fill(editorText);
  const recover = page.getByRole('button', { name: '저장 결과 다시 확인', exact: true });
  await expect(recover).toBeVisible();

  const enabled = await requests.post(`${path}/collaboration/enable`, {
    headers: { 'X-Actor-Id': peer!.id }, data: { expectedVersion: document.version + 1 },
  });
  expect(enabled.status()).toBe(200);
  await expectDocumentMenuItem(page, '버전 기록', 'absent');

  await recover.click();
  await expectDocumentMenuItem(page, '버전 기록');
  await expect(page.locator('.docs-save-state')).toHaveText('동기화됨');
  await expect(page.locator('.docs-live-prose')).toHaveText(editorText);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
});

test('공동 편집 중 저장 결과를 확인하면 기다리는 동안 받은 동료의 속성 변경도 반영한다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  const path = `/api/documents/${document.id}`;
  const { users } = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  const peer = users.find(user => user.id !== document.authorId);
  expect(peer).toBeDefined();
  const enabled = await requests.post(`${path}/collaboration/enable`, { data: { expectedVersion: document.version } });
  expect(enabled.status()).toBe(200);
  const peerTitle = `${document.title} 동료가 저장한 제목`;
  let peerBroadcast: Promise<unknown> | undefined;
  page.on('websocket', socket => {
    if (socket.url().includes('/collaboration')) {
      peerBroadcast = socket.waitForEvent('framereceived', frame => frame.payload.toString().includes(peerTitle));
    }
  });
  await openDocument(page, document);
  await expect(page.locator('.docs-save-state')).toHaveText('동기화됨');
  const title = page.getByRole('textbox', { name: '문서 제목', exact: true });
  const attempts = await loseFirstSaveResponse(page, path);
  await title.fill(`${document.title} 먼저 저장한 제목`);
  const recover = page.getByRole('button', { name: '저장 결과 다시 확인', exact: true });
  await expect(recover).toBeVisible();
  expect(attempts).toHaveLength(1);
  const first = attempts[0] as { expectedVersion: number };

  const remote = await requests.patch(path, {
    headers: { 'X-Actor-Id': peer!.id }, data: { expectedVersion: first.expectedVersion + 1, title: peerTitle, status: 'published' },
  });
  expect(remote.status()).toBe(200);
  const peerDocument = await remote.json() as DocPage;
  expect(peerBroadcast).toBeDefined();
  await peerBroadcast;

  await recover.click();
  await expect(title).toHaveValue(peerTitle);
  await expect(page.locator('.docs-status-pill')).toHaveText('공유 표시');
  await expect(page.locator('.docs-save-state')).toHaveText('동기화됨');
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);

  const laterTitle = `${document.title} 확인하고 이어서 저장한 제목`;
  await title.fill(laterTitle);
  await expect.poll(() => attempts.length).toBe(3);
  await expect(page.locator('.docs-save-state')).toHaveText('동기화됨');
  expect(attempts[2]).toMatchObject({ expectedVersion: peerDocument.version, title: laterTitle });
});

test('문서 편집·댓글이 저장 버튼 없이 저장되고 이전 내용 복구는 새 버전으로 기록된다', async ({ page, syntheticDocument }) => {
  const { document, requests, initialText } = syntheticDocument;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const savedDocument = async () => ((await (await requests.get('/api/workspace')).json()) as WorkspaceSnapshot)
    .documents.find(value => value.id === document.id);
  await openDocument(page, document);
  // Opening a document for editing starts collaboration; there is no save or start button.
  await waitCollaborationStarted(page);
  await expect(page.getByRole('button', { name: /^(저장|속성 저장|공동 편집 시작)$/ })).toHaveCount(0);

  const editedTitle = `${document.title} 수정`;
  const editedText = '브라우저에서 작성하고 저장한 문서 내용입니다.';
  await page.getByRole('textbox', { name: '문서 제목', exact: true }).fill(editedTitle);
  await page.locator('.docs-live-prose').fill(editedText);
  await expect.poll(async () => {
    const saved = await savedDocument();
    return [saved?.title, saved?.plainText];
  }).toEqual([editedTitle, editedText]);
  await waitDocumentSaved(page);

  const comment = '저장된 설계에 대한 합성 검증 의견입니다.';
  await openDocumentPanelTab(page, '댓글');
  await page.getByRole('textbox', { name: '새 문서 댓글', exact: true }).fill(comment);
  await page.getByRole('button', { name: '댓글 남기기', exact: true }).click();
  await expect(page.locator('.docs-comment p')).toHaveText(comment);
  const comments = await (await requests.get(`/api/comments?resourceType=document&resourceId=${document.id}`)).json() as Comment[];
  expect(comments.map(value => value.body)).toEqual([comment]);

  await page.reload();
  await expect(page.getByRole('textbox', { name: '문서 제목', exact: true })).toHaveValue(editedTitle);
  await expect(page.locator('.docs-live-prose')).toContainText(editedText);
  await waitDocumentSaved(page);
  await openDocumentPanel(page);
  await expect(page.locator('.docs-comment p')).toHaveText(comment);
  await page.getByRole('button', { name: '이력', exact: true }).click();
  await page.locator('.docs-revision').last().click();
  await expect(page.locator('.docs-history-preview')).toContainText(initialText);
  const beforeRestore = (await savedDocument())!.version;
  page.once('dialog', dialog => dialog.accept());
  const restoreResponse = page.waitForResponse(response => response.url().endsWith(`/api/documents/${document.id}/restore`) && response.request().method() === 'POST');
  await page.getByRole('button', { name: '이 버전으로 복구', exact: true }).click();
  const restored = await restoreResponse;
  expect(restored.status()).toBe(200);
  expect(restored.request().postDataJSON().expectedVersion).toBe(beforeRestore);
  await expect(page.getByRole('textbox', { name: '문서 제목', exact: true })).toHaveValue(document.title);
  await expect(page.locator('.docs-live-prose')).toContainText(initialText);
  await waitDocumentSaved(page);

  const revisions = await (await requests.get(`/api/documents/${document.id}/revisions`)).json() as DocRevision[];
  expect(revisions[0]).toMatchObject({ version: beforeRestore + 1, summary: `${documentRevisionLabel(revisions.find(value => value.version === 1)!)}에서 복구`, plainText: initialText });
  expect(revisions.some(value => value.plainText === editedText && value.title === editedTitle)).toBe(true);
  expect(revisions.find(value => value.version === 1)?.plainText).toBe(initialText);
  expect(errors).toEqual([]);
});

test('360px 문서 이력 복구 응답이 끊겨도 새로고침 후 같은 복구를 확인하고 최신 본문과 초안을 유지한다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  const path = `/api/documents/${document.id}`;
  const edited = await requests.patch(path, { data: { expectedVersion: document.version, content: richParagraph('복구 전에 저장한 문단') } });
  expect(edited.ok()).toBe(true);
  await page.setViewportSize({ width: 360, height: 820 });
  await blockCollaborationStart(page);
  await openDocument(page, document);
  await waitManualEditor(page);
  await page.getByRole('button', { name: '정보 패널 열기', exact: true }).click();
  await page.getByRole('button', { name: '이력', exact: true }).click();
  await page.locator('.docs-revision').last().click();

  const attempts: unknown[] = [];
  await page.route(`**${path}/restore`, async route => {
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort('failed');
    } else await route.continue();
  });
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: '이 버전으로 복구', exact: true }).click();
  const retry = page.getByRole('button', { name: '버전 복구 결과 다시 확인', exact: true });
  await expect(retry).toBeVisible();
  await page.getByRole('button', { name: '문서 정보 패널 닫기', exact: true }).click();

  const draftTitle = `${document.title} 확인 전 입력한 제목`;
  const title = page.getByRole('textbox', { name: '문서 제목', exact: true });
  await title.fill(draftTitle);
  const peerText = '복구 이후 동료가 저장한 최신 문단';
  const peer = await requests.patch(path, { headers: { 'X-Actor-Id': 'user-seo' }, data: {
    expectedVersion: 3, content: richParagraph(peerText),
  } });
  expect(peer.ok()).toBe(true);
  await page.reload();
  await expect(retry).toBeVisible();
  await expect(title).toHaveValue(draftTitle);
  await expect(page.locator('.docs-prose')).toHaveText(peerText);
  await retry.click();
  await expect(page.getByText('버전 복구 결과를 확인했습니다.', { exact: true })).toBeVisible();
  await expect(title).toHaveValue(draftTitle);
  await expect(page.locator('.docs-prose')).toHaveText(peerText);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);

  // Once the restore is confirmed, the title typed meanwhile is saved on top of the peer's body.
  await waitDocumentSaved(page);
  const revisions = await (await requests.get(`${path}/revisions`)).json() as DocRevision[];
  expect(revisions.map(value => value.version)).toEqual([5, 4, 3, 2, 1]);
  expect(revisions.filter(value => value.summary === `${documentRevisionLabel(revisions.find(item => item.version === 1)!)}에서 복구`)).toHaveLength(1);
  expect(revisions[1].plainText).toBe(peerText);
  expect(revisions[0]).toMatchObject({ title: draftTitle, plainText: peerText });
});

test('이력 조회가 실패하면 같은 문서에서 다시 불러올 수 있고 다른 문서의 버전을 표시하지 않는다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  const otherTitle = `${document.title} 다른 문서`;
  const response = await requests.post('/api/documents', { data: { projectId: document.projectId, title: otherTitle, content: richParagraph('별개 이력') } });
  expect(response.status()).toBe(201);
  const other = await response.json() as DocPage;
  // Starting collaboration on the second document would change its version and reload the history by itself.
  await blockCollaborationStart(page);
  await openDocument(page, document);
  await openDocumentPanelTab(page, '이력');
  await page.locator('.docs-revision').click();
  await expect(page.locator('.docs-history-preview')).toContainText(document.title);

  let reads = 0;
  await page.route(`**/api/documents/${other.id}/revisions`, async route => {
    if (++reads === 1) await route.fulfill({ status: 503, json: { error: '문서 이력을 잠시 읽을 수 없습니다.' } });
    else await route.continue();
  });
  await page.evaluate(hash => { window.location.hash = hash; }, `#/${other.projectId}/documents/${other.id}`);
  const retry = page.getByRole('button', { name: '이력 다시 불러오기', exact: true });
  await expect(retry).toBeVisible();
  await expect(page.locator('.docs-revision')).toHaveCount(0);
  await expect(page.locator('.docs-history-preview')).toHaveCount(0);
  await retry.click();
  await page.locator('.docs-revision').click();
  await expect(page.locator('.docs-history-preview')).toContainText(otherTitle);
  expect(reads).toBe(2);
});

test('360px 문서 댓글의 응답이 끊겨도 새로고침 뒤 같은 댓글만 확인하고 다음 초안을 보존한다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  await page.setViewportSize({ width: 360, height: 820 });
  await openDocument(page, document);
  const field = page.getByRole('textbox', { name: '새 문서 댓글', exact: true });
  const openPanel = page.getByRole('button', { name: '정보 패널 열기', exact: true });
  await openPanel.click();
  const original = '응답이 끊기기 전에 서버에 저장한 의견';
  const next = '별도로 작성 중인 다음 의견';
  const attempts: unknown[] = [];
  let committed: Comment | undefined;
  await page.route('**/api/comments', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts.push(route.request().postDataJSON());
    if (attempts.length > 1) return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    committed = await response.json() as Comment;
    await route.abort('failed');
  });
  await field.fill(original);
  await page.getByRole('button', { name: '댓글 남기기', exact: true }).click();
  const recover = page.getByRole('button', { name: '댓글 결과 다시 확인', exact: true });
  await expect(recover).toBeEnabled();
  await expect(page.getByRole('alert').filter({ hasText: '댓글 등록 결과를 확인하지 못했습니다.' })).toBeVisible();
  await field.fill(next);
  page.on('dialog', dialog => dialog.accept());
  await page.reload();
  await openPanel.click();
  await expect(field).toHaveValue(next);

  const replay = page.waitForResponse(response => new URL(response.url()).pathname === '/api/comments' && response.request().method() === 'POST');
  await recover.click();
  const response = await replay;
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual(committed);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatchObject({ resourceType: 'document', resourceId: document.id, body: original,
    requestId: expect.any(String), expectedRestoreGeneration: expect.any(String) });
  expect(attempts[1]).toEqual(attempts[0]);
  await expect(recover).toHaveCount(0);
  await expect(field).toHaveValue(next);
  await expect(page.locator('.docs-comment p').filter({ hasText: original })).toHaveCount(1);
  const comments = await requests.get(`/api/comments?resourceType=document&resourceId=${document.id}`);
  expect(await comments.json()).toEqual([committed]);
});

test('360px에서 문서 링크를 삽입하고 선택한 글의 서식을 유지하며 주소를 수정한다', async ({ page, syntheticDocument }) => {
  await page.setViewportSize({ width: 360, height: 820 });
  const { document, requests, initialText } = syntheticDocument;
  const linkedTitle = '설치 안내', inserted = 'https://example.test/guide', initial = 'https://example.test/draft', edited = 'https://example.test/release';
  const seeded = await requests.patch(`/api/documents/${document.id}`, { data: { expectedVersion: document.version, content: {
    type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: initialText }] },
      { type: 'paragraph', content: [{ type: 'text', text: linkedTitle, marks: [{ type: 'bold' }] }] },
    ],
  } } });
  expect(seeded.ok(), await seeded.text()).toBe(true);
  await openDocument(page, document);
  const editor = page.locator('.docs-prose[contenteditable="true"]');
  // At 360px the toolbar hides text formatting: a link goes in from the insert menu, or from the selection menu for selected text.
  const selectionLink = page.getByRole('toolbar', { name: '선택한 본문', exact: true }).getByRole('button', { name: '링크', exact: true });
  const url = page.getByRole('textbox', { name: '링크 URL', exact: true });
  const insert = page.getByRole('button', { name: '삽입', exact: true });
  await editor.locator('p').first().click();
  await editor.press('Control+Home');
  await insertDocumentBlock(page, '링크');
  await url.fill(inserted);
  await insert.click();
  await expect(editor.getByRole('link', { name: inserted, exact: true })).toHaveAttribute('href', inserted);
  await page.keyboard.insertText(' 이어 쓴 문장 ');
  await expect(editor.locator('p').first()).toHaveText(`${inserted} 이어 쓴 문장 ${initialText}`);
  await expect(editor.locator('p').first().getByRole('link')).toHaveText(inserted);

  await editor.press('Control+End');
  await page.keyboard.press('Shift+Home');
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(linkedTitle);
  await selectionLink.click();
  await url.fill(initial);
  await insert.click();
  const titleLink = editor.getByRole('link', { name: linkedTitle, exact: true });
  await expect(titleLink).toHaveAttribute('href', initial);
  await expect(editor.locator('p').last().locator('strong')).toHaveText(linkedTitle);
  await editor.press('Control+End');
  await page.keyboard.press('ArrowLeft');
  await insertDocumentBlock(page, '링크');
  await expect(url).toHaveValue(initial);
  await url.fill(edited);
  await insert.click();
  await expect(titleLink).toHaveAttribute('href', edited);

  await waitDocumentSaved(page);
  await page.reload();
  await expect(editor.getByRole('link')).toHaveCount(2);
  await expect(titleLink).toHaveAttribute('href', edited);
  await expect(editor.locator('p').last().locator('strong')).toHaveText(linkedTitle);
});

test('수동 문서의 제목 초안은 다른 사용자가 저장한 본문·상태와 함께 보존된다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  const { users } = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  const peer = users.find(user => user.id !== document.authorId);
  expect(peer).toBeDefined();
  const path = `/api/documents/${document.id}`;
  const peerHeaders = { 'X-Actor-Id': peer!.id };
  const browserWrites: unknown[] = [];
  page.on('request', request => {
    if (request.url().endsWith(path) && request.method() === 'PATCH') browserWrites.push(request.postDataJSON());
  });

  await page.addInitScript(actorId => localStorage.setItem('donefac.actor', actorId), document.authorId);
  await blockCollaborationStart(page);
  await openDocument(page, document);
  const title = page.getByRole('textbox', { name: '문서 제목', exact: true });
  const localTitle = `${document.title} 내 제목`;
  const peerBody = '다른 작업자가 새로 저장한 본문입니다.';
  const accepted = page.waitForResponse(response => response.url().endsWith(path) && response.request().method() === 'PATCH' && response.status() === 200);
  await title.fill(localTitle);

  // The peer saves before the automatic save goes out. That save is refused, and the
  // title is saved again on top of the peer's body and status without a conflict.
  const remote = await requests.patch(path, {
    headers: peerHeaders,
    data: { expectedVersion: document.version, content: richParagraph(peerBody), status: 'published' },
  });
  expect(remote.status()).toBe(200);
  const remoteDocument = await remote.json() as DocPage;
  const saved = await (await accepted).json() as DocPage;
  expect(saved).toMatchObject({ title: localTitle, plainText: peerBody, status: 'published' });
  const titleWrite = { title: localTitle, requestId: expect.any(String), expectedRestoreGeneration: expect.any(String) };
  expect(browserWrites).toEqual([{ ...titleWrite, expectedVersion: document.version }, { ...titleWrite, expectedVersion: remoteDocument.version }]);
  await expect(page.locator('.docs-prose')).toHaveText(peerBody);
  await expect(page.locator('.docs-status-pill')).toHaveText('공유 표시');
  await expect(title).toHaveValue(localTitle);
  await expect(page.locator('.docs-conflict')).toHaveCount(0);
  await waitDocumentSaved(page);

  // A peer renaming the same title is a real conflict: the browser asks which title to keep.
  const peerTitle = `${document.title} 다른 작업자 제목`;
  await title.fill(`${document.title} 두 번째 내 제목`);
  const renamed = await requests.patch(path, { headers: peerHeaders, data: { expectedVersion: saved.version, title: peerTitle } });
  expect(renamed.status()).toBe(200);
  const renamedDocument = await renamed.json() as DocPage;
  await page.getByRole('button', { name: '서버 최신본 보기', exact: true }).click();
  const review = page.getByRole('form', { name: '문서 속성 충돌 검토', exact: true });
  const savedTitle = review.getByRole('radio', { name: '서버 저장값', exact: true });
  await expect(savedTitle).toHaveAccessibleDescription(peerTitle);
  await savedTitle.check();
  await review.getByRole('button', { name: '선택한 내용으로 편집 계속', exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(title).toHaveValue(peerTitle);
  await expect(page.locator('.docs-save-state')).toHaveText('저장됨');
  const snapshot = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  expect(snapshot.documents.find(value => value.id === document.id)).toMatchObject({
    version: renamedDocument.version, title: peerTitle, plainText: peerBody, status: 'published',
  });
  expect(browserWrites.length).toBeLessThanOrEqual(3);
});

test('문서의 미저장 편집은 새로고침과 409 충돌에도 유지되고 사본으로 보관된다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  await blockCollaborationStart(page);
  await openDocument(page, document);
  const saves = await holdDocumentSaves(page, document.id);
  const localTitle = `${document.title} 내 편집`;
  const localText = '다른 사용자의 변경으로 덮어쓰면 안 되는 내 문서 내용입니다.';
  const remoteText = '다른 사용자가 먼저 저장한 문서 내용입니다.';
  await page.getByRole('textbox', { name: '문서 제목', exact: true }).fill(localTitle);
  await page.locator('.docs-prose').fill(localText);

  const remote = await requests.patch(`/api/documents/${document.id}`, {
    data: { expectedVersion: document.version, title: `${document.title} 다른 편집`, content: richParagraph(remoteText) },
  });
  expect(remote.status()).toBe(200);
  // Posting a comment calls refresh(), reproducing a new server snapshot while
  // the rich-text buffer is dirty. Saving must retain its original base version.
  await openDocumentPanelTab(page, '댓글');
  await page.getByRole('textbox', { name: '새 문서 댓글', exact: true }).fill('스냅샷을 새로 불러오는 합성 댓글');
  await page.getByRole('button', { name: '댓글 남기기', exact: true }).click();
  await expect(page.locator('.docs-comment p')).toContainText('스냅샷을 새로 불러오는 합성 댓글');
  await expect(page.getByRole('textbox', { name: '문서 제목', exact: true })).toHaveValue(localTitle);
  await expect(page.locator('.docs-prose')).toContainText(localText);

  // Either the refreshed snapshot already showed the conflict (no save sent), or the automatic
  // save written before the peer's change reaches the server only now and is refused.
  const conflict = page.locator('.docs-conflict');
  await expect.poll(async () => saves.count() > 0 || await conflict.isVisible()).toBe(true);
  if (saves.count()) {
    const saveResponse = page.waitForResponse(response => response.url().endsWith(`/api/documents/${document.id}`) && response.request().method() === 'PATCH');
    await saves.release();
    const rejected = await saveResponse;
    expect(rejected.request().postDataJSON().expectedVersion).toBe(document.version);
    expect(rejected.status()).toBe(409);
  }
  await expect(conflict).toBeVisible();
  await expect(page.getByRole('textbox', { name: '문서 제목', exact: true })).toHaveValue(localTitle);
  await expect(page.locator('.docs-prose')).toContainText(localText);
  await page.getByRole('button', { name: '서버 최신본 보기', exact: true }).click();
  await expect(page.locator('.docs-latest-preview')).toContainText(remoteText);

  const copyResponse = page.waitForResponse(response => response.url().endsWith('/api/documents') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '내 편집을 새 문서로 보관', exact: true }).click();
  const copiedResponse = await copyResponse;
  expect(copiedResponse.status()).toBe(201);
  const copy = await copiedResponse.json() as DocPage;
  expect(copy.id).not.toBe(document.id);
  expect(copy.plainText).toBe(localText);
  await expect(page.getByRole('textbox', { name: '문서 제목', exact: true })).toHaveValue(`${localTitle} (편집 사본)`);
  await expect(page.locator('.docs-prose')).toContainText(localText);
  await waitDocumentSaved(page);
  const snapshot = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  expect(snapshot.documents.find(value => value.id === document.id)?.plainText).toBe(remoteText);
  expect(snapshot.documents.find(value => value.id === document.id)?.version).toBe(2);
});

test('360px 편집 사본의 응답을 잃은 뒤 한 건만 확인하고 그 사이 작성한 내용을 보존한다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  await page.setViewportSize({ width: 360, height: 820 });
  await blockCollaborationStart(page);
  await openDocument(page, document);
  const saves = await holdDocumentSaves(page, document.id);
  const editor = page.locator('.docs-prose');
  const body = '응답 유실 전에 새 문서로 보관할 본문';
  const laterBody = '사본 제출 뒤 원래 문서에서 이어서 쓴 본문';
  await editor.fill(body);
  const remote = await requests.patch(`/api/documents/${document.id}`, {
    data: { expectedVersion: document.version, content: richParagraph('동료가 저장한 최신 본문') },
  });
  expect(remote.status()).toBe(200);
  await expect.poll(saves.count).toBe(1);
  await saves.release();
  const saveCopy = page.getByRole('button', { name: '내 편집을 새 문서로 보관', exact: true });
  await expect(saveCopy).toBeVisible();

  const attempts: unknown[] = [];
  let failList = false;
  let failedLists = 0;
  await page.route('**/api/workspace', route => {
    if (route.request().method() !== 'GET' || !failList) return route.continue();
    failList = false;
    failedLists++;
    return route.fulfill({ status: 503, json: { error: '합성 문서 목록 오류' } });
  });
  await page.route('**/api/documents', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts.push(route.request().postDataJSON());
    const response = await route.fetch();
    if (attempts.length === 1) {
      expect(response.status()).toBe(201);
      return route.abort('failed');
    }
    expect(response.status()).toBe(200);
    failList = true;
    return route.fulfill({ response });
  });
  await saveCopy.click();
  const retryCopy = page.getByRole('button', { name: '사본 저장 결과 다시 확인', exact: true });
  await expect(retryCopy).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: '편집 버리고 최신본 열기', exact: true }).click();
  await expect(editor).toHaveText('동료가 저장한 최신 본문');
  await editor.fill(laterBody);
  const sequences = await page.evaluate(({ actorId, id }) => {
    const draft = JSON.parse(localStorage.getItem(`donefac:document-draft:${actorId}:${id}`) ?? 'null');
    const attempt = JSON.parse(sessionStorage.getItem(`donefac:document-edit-copy:${JSON.stringify([actorId, id])}`) ?? 'null');
    return { draft: draft?.editSequence, attempted: attempt?.editSequence };
  }, { actorId: document.authorId, id: document.id });
  expect(sequences.draft).toEqual(expect.any(Number));
  expect(sequences.draft).toBe(sequences.attempted);
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(editor).toHaveText(laterBody);
  await retryCopy.click();
  const retryList = page.getByRole('button', { name: '사본 목록 다시 불러오기', exact: true });
  await expect(retryList).toBeVisible();
  expect(attempts[0]).toMatchObject({ requestId: expect.any(String), expectedRestoreGeneration: expect.any(String), content: richParagraph(body) });
  expect(attempts[1]).toEqual(attempts[0]);
  expect(failedLists).toBe(1);
  await retryList.click();
  await expect(retryList).toHaveCount(0);
  await expect(editor).toHaveText(laterBody);
  await expect(page).toHaveURL(new RegExp(`/documents/${document.id}$`));
  expect(attempts).toHaveLength(2);
  await waitDocumentSaved(page);

  const { documents } = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  const copies = documents.filter(value => value.title === `${document.title} (편집 사본)`);
  expect(copies).toHaveLength(1);
  expect(copies[0].plainText).toBe(body);
  // The body written after discarding the conflicting edit is saved on its own.
  expect(documents.find(value => value.id === document.id)?.plainText).toBe(laterBody);
});

test('편집 사본이 최신 목록에서 잠시 빠져도 원래 초안과 확인한 사본을 유지한다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  await blockCollaborationStart(page);
  await openDocument(page, document);
  const saves = await holdDocumentSaves(page, document.id);
  const editor = page.locator('.docs-prose');
  const body = '문서 목록이 갱신되기 전에 보관할 초안';
  const remoteText = '사본을 만들기 전에 동료가 저장한 본문';
  await editor.fill(body);
  // A peer saves first, so the held automatic save is refused and the edit can only be kept as a copy.
  const remote = await requests.patch(`/api/documents/${document.id}`, { data: { expectedVersion: document.version, content: richParagraph(remoteText) } });
  expect(remote.status()).toBe(200);
  // Either the browser sees the peer's save first, or its held save is refused once released.
  const conflict = page.locator('.docs-conflict');
  await expect.poll(async () => saves.count() > 0 || await conflict.isVisible()).toBe(true);
  await saves.release();
  await expect(conflict).toBeVisible();
  let copy: DocPage | undefined;
  let hideCopy = false;
  let posts = 0;
  await page.route('**/api/documents', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    copy = await response.json() as DocPage;
    hideCopy = true;
    return route.fulfill({ response });
  });
  await page.route('**/api/workspace', async route => {
    if (route.request().method() !== 'GET' || !hideCopy) return route.continue();
    hideCopy = false;
    const response = await route.fetch();
    const workspace = await response.json() as WorkspaceSnapshot;
    return route.fulfill({ response, json: { ...workspace, documents: workspace.documents.filter(value => value.id !== copy?.id) } });
  });
  await page.getByRole('button', { name: '내 편집을 새 문서로 보관', exact: true }).click();
  const list = page.getByRole('button', { name: '사본 목록 다시 불러오기', exact: true });
  await expect(list).toBeVisible();
  await expect(editor).toHaveText(body);
  expect(copy).toBeDefined();
  await list.click();
  await expect(page).toHaveURL(new RegExp(`/documents/${copy!.id}$`));
  await expect(editor).toHaveText(body);
  expect(posts).toBe(1);
  await page.goBack();
  await expect(editor).toHaveText(remoteText);
});

test('문서 이동을 취소할 수 있고 승인한 이동 후에도 로컬 초안을 복원한다', async ({ page, syntheticDocument }) => {
  const { document } = syntheticDocument;
  // While the server cannot take the edit, the local draft guards navigation and comes back.
  await blockCollaborationStart(page);
  await openDocument(page, document);
  await failDocumentSaves(page, document.id);
  const localText = '문서를 떠나도 보존할 합성 편집 내용입니다.';
  await page.locator('.docs-prose').fill(localText);

  page.once('dialog', dialog => dialog.dismiss());
  await issuesNavigation(page).click();
  await expect(page.locator('.docs-prose')).toContainText(localText);
  expect(page.url()).toContain(`/documents/${document.id}`);

  page.once('dialog', dialog => dialog.accept());
  await issuesNavigation(page).click();
  await expect(page.locator('.documents-feature')).toHaveCount(0);
  await page.getByRole('button', { name: '문서', exact: true }).click();
  await page.locator('.docs-tree-link').filter({ hasText: document.title }).click();
  await expect(page.locator('.docs-prose')).toContainText(localText);
  await expect(page.locator('.docs-save-state')).toHaveText('저장 결과 미확인');
});

test('문서 이동과 뒤로 가기에서 실행 취소가 다른 문서 내용을 가져오지 않는다', async ({ page, syntheticDocument }) => {
  const { document, requests, initialText } = syntheticDocument;
  const otherBody = '별도로 저장된 두 번째 문서 본문';
  const response = await requests.post('/api/documents', { data: {
    projectId: document.projectId, title: `${document.title} 두 번째`, content: richParagraph(otherBody),
  } });
  expect(response.status()).toBe(201);
  const other = await response.json() as DocPage;
  await page.setViewportSize({ width: 360, height: 820 });
  await blockCollaborationStart(page);
  await openDocument(page, document);
  // Keep both drafts local so undo history is the only thing that could carry text across documents.
  await failDocumentSaves(page, document.id);
  await failDocumentSaves(page, other.id);
  const title = page.getByRole('textbox', { name: '문서 제목', exact: true });
  const editor = page.locator('.docs-prose[contenteditable="true"]');
  const firstDraft = `${initialText} 첫 번째 초안`;
  await editor.fill(firstDraft);
  await expect(editor).toHaveText(firstDraft);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('.docs-tree-link').getByText(other.title, { exact: true }).click();
  await expect(title).toHaveValue(other.title);
  await expect(editor).toHaveText(otherBody);
  await editor.press('Control+z');
  await expect(editor).toHaveText(otherBody);
  await expect(page.locator('.docs-save-state')).toHaveText('저장됨');

  const secondDraft = `${otherBody} 두 번째 초안`;
  await editor.fill(secondDraft);
  await editor.press('Control+z');
  await expect(editor).toHaveText(otherBody);
  await editor.press('Control+z');
  await expect(editor).toHaveText(otherBody);
  await editor.press('Control+Shift+z');
  await expect(editor).toHaveText(secondDraft);

  page.once('dialog', dialog => dialog.accept());
  await page.goBack();
  await expect(title).toHaveValue(document.title);
  await expect(editor).toHaveText(firstDraft);
  await editor.press('Control+z');
  await expect(editor).toHaveText(firstDraft);
  await editor.press('Control+Shift+z');
  await expect(editor).toHaveText(firstDraft);
  const state = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  expect(state.documents.find(value => value.id === document.id)?.plainText).toBe(initialText);
  expect(state.documents.find(value => value.id === other.id)?.plainText).toBe(otherBody);
});

test('보내지 않은 문서 댓글은 이동을 막고 문서·작업자별로 따로 복원된다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  const second = await (await requests.post('/api/documents', {
    data: { projectId: document.projectId, title: `${document.title} 두 번째 문서`, content: richParagraph('두 번째 합성 문서') },
  })).json() as DocPage;
  await openDocument(page, document);
  const actorPicker = page.getByLabel('작업자 선택', { exact: true });
  const initialActor = await actorPicker.inputValue();
  const snapshot = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  const otherActor = snapshot.users.find(user => user.id !== initialActor);
  expect(otherActor).toBeDefined();
  const commentA = '첫 번째 문서에서 아직 보내지 않은 의견';
  const commentB = '두 번째 문서에서 아직 보내지 않은 의견';
  const commentOtherActor = '다른 작업자에게만 보이는 임시 의견';
  const commentInput = page.getByRole('textbox', { name: '새 문서 댓글', exact: true });
  await openDocumentPanel(page);
  await commentInput.fill(commentA);
  await waitDocumentSaved(page);

  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('.docs-tree-link').getByText(second.title, { exact: true }).click();
  await expect(page.getByRole('textbox', { name: '문서 제목', exact: true })).toHaveValue(document.title);
  await expect(commentInput).toHaveValue(commentA);

  page.once('dialog', dialog => dialog.accept());
  await page.locator('.docs-tree-link').getByText(second.title, { exact: true }).click();
  await expect(commentInput).toHaveValue('');
  await commentInput.fill(commentB);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('.docs-tree-link').getByText(document.title, { exact: true }).click();
  await expect(commentInput).toHaveValue(commentA);

  page.once('dialog', dialog => dialog.accept());
  await actorPicker.selectOption(otherActor!.id);
  await expect(actorPicker).toHaveValue(otherActor!.id);
  await expect(commentInput).toHaveValue('');
  await commentInput.fill(commentOtherActor);
  page.once('dialog', dialog => dialog.accept());
  await actorPicker.selectOption(initialActor);
  await expect(commentInput).toHaveValue(commentA);

  page.once('dialog', dialog => dialog.dismiss());
  await issuesNavigation(page).click();
  await expect(commentInput).toHaveValue(commentA);
  page.once('dialog', dialog => dialog.accept());
  await issuesNavigation(page).click();
  await expect(page.locator('.documents-feature')).toHaveCount(0);
  await page.getByRole('button', { name: '문서', exact: true }).click();
  await page.locator('.docs-tree-link').getByText(document.title, { exact: true }).click();
  await openDocumentPanel(page);
  await expect(commentInput).toHaveValue(commentA);
  expect(await (await requests.get(`/api/comments?resourceType=document&resourceId=${document.id}`)).json()).toEqual([]);

  await page.getByRole('button', { name: '댓글 남기기', exact: true }).click();
  await expect(page.locator('.docs-comment p')).toHaveText(commentA);
  await expect(commentInput).toHaveValue('');
  await page.reload();
  await openDocumentPanel(page);
  await expect(commentInput).toHaveValue('');
  await expect(page.locator('.docs-comment p')).toHaveText(commentA);
});

test('문서 저장 응답을 기다리는 동안 작업자 전환을 막고 다른 작업자의 초안은 보존한다', async ({ page, syntheticDocument }) => {
  const { document, requests } = syntheticDocument;
  await blockCollaborationStart(page);
  await openDocument(page, document);
  const picker = page.getByLabel('작업자 선택', { exact: true });
  const actorA = await picker.inputValue();
  const snapshot = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  const actorB = snapshot.users.find(user => user.id !== actorA);
  expect(actorB).toBeDefined();

  // Actor B's saves fail, so B's draft stays local; actor A's save waits for the gate.
  let releaseResponse = () => {};
  const responseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
  let observeRequest = () => {};
  const requestObserved = new Promise<void>(resolve => { observeRequest = resolve; });
  let requestActor = '';
  await page.route(`**/api/documents/${document.id}`, async route => {
    if (route.request().method() !== 'PATCH') { await route.continue(); return; }
    const actor = route.request().headers()['x-actor-id'];
    if (actor === actorB!.id) {
      await route.abort('failed');
      return;
    }
    requestActor = actor;
    const response = await route.fetch();
    observeRequest();
    await responseGate;
    await route.fulfill({ response });
  });

  await picker.selectOption(actorB!.id);
  // The editor is read-only for a moment while it reloads for the new actor.
  await expect(page.locator('.docs-prose')).toHaveAttribute('contenteditable', 'true');
  await page.locator('.docs-prose').fill('작업자 B의 아직 저장하지 않은 초안');
  await expect(page.locator('.docs-save-state')).toHaveText('저장 결과 미확인');
  page.once('dialog', dialog => dialog.accept());
  await picker.selectOption(actorA);
  await expect(page.locator('.docs-prose')).not.toContainText('작업자 B의 아직 저장하지 않은 초안');
  await expect(page.locator('.docs-prose')).toHaveAttribute('contenteditable', 'true');
  try {
    await page.locator('.docs-prose').fill('작업자 A가 저장하는 내용');
    await requestObserved;
    await expect(page.locator('.docs-save-state')).toHaveText('저장 중');
    await picker.selectOption(actorB!.id);
    await expect(picker).toHaveValue(actorA);
    await expect(page.locator('.docs-prose')).toContainText('작업자 A가 저장하는 내용');
  } finally { releaseResponse(); }
  await expect(page.locator('.docs-save-state')).toHaveText('저장됨');
  expect(requestActor).toBe(actorA);
  await picker.selectOption(actorB!.id);
  await expect(page.locator('.docs-prose')).toContainText('작업자 B의 아직 저장하지 않은 초안');
  await expect(page.locator('.docs-save-state')).toHaveText('저장 결과 미확인');
  const revisions = await (await requests.get(`/api/documents/${document.id}/revisions`)).json() as DocRevision[];
  expect(revisions[0].authorId).toBe(actorA);
  expect(revisions[0].plainText).toBe('작업자 A가 저장하는 내용');
});

test('360px에서 다른 프로젝트 연결 업무를 열고 돌아와도 문서 절과 초안을 유지한다', async ({ page, syntheticDocument }) => {
  test.setTimeout(65_000);
  const { document, requests } = syntheticDocument;
  const workspace = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  const documentProject = workspace.projects.find(project => project.id === document.projectId);
  const issueProject = workspace.projects.find(project => project.id !== document.projectId);
  const assignee = workspace.users[1];
  if (!documentProject || !issueProject || !assignee) throw new Error('교차 프로젝트 업무를 검증할 합성 자료가 없습니다.');
  const sectionId = `decision-${randomUUID()}`;
  const sectionHeading = '일정 결정 사항';
  const originalBody = '업무를 연결한 저장 본문입니다.';
  const saved = await requests.patch(`/api/documents/${document.id}`, {
    data: { expectedVersion: document.version, content: { type: 'doc', content: [
      { type: 'heading', attrs: { level: 2, sectionId }, content: [{ type: 'text', text: sectionHeading }] },
      richParagraph(originalBody).content![0],
    ] } },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  const documentHash = documentSectionHash(document.id, sectionId, documentProject.id);
  const routePath = documentHash.split('?')[0];
  const currentRoute = () => {
    const [path, search] = new URL(page.url()).hash.split('?');
    return { path, parameters: Object.fromEntries(new URLSearchParams(search)) };
  };
  const prompts: string[] = [];
  let approve = false;
  const handleDialog = async (dialog: Dialog) => {
    prompts.push(dialog.message());
    if (approve) await dialog.accept();
    else await dialog.dismiss();
  };
  let issue: Issue | undefined;
  try {
    const response = await requests.post('/api/issues', { data: {
      projectId: issueProject.id, title: `${document.title} 연결 업무`, assigneeId: assignee.id, status: 'in_progress',
    } });
    expect(response.status(), await response.text()).toBe(201);
    issue = await response.json() as Issue;
    expect((await requests.post('/api/resource-links', { data: { issueId: issue.id, documentId: document.id, kind: 'related' } })).status()).toBe(201);

    await page.setViewportSize({ width: 360, height: 820 });
    // The document edit stays local (its save cannot reach the server) so leaving it stays guarded.
    await blockCollaborationStart(page);
    await failDocumentSaves(page, document.id);
    await page.goto(`/${documentHash}`);
    await waitManualEditor(page);
    const localTitle = `${document.title} 현지 편집`;
    const localBody = '업무를 확인하는 동안에도 유지할 문서 편집';
    const localComment = '아직 보내지 않은 이 문서의 댓글';
    const docTitle = page.locator('.docs-title-input');
    const editor = page.locator('.docs-prose');
    const section = editor.locator(`[data-document-section-id="${sectionId}"]`);
    const documentComment = page.getByRole('textbox', { name: '새 문서 댓글', exact: true });
    await expect(section).toHaveText(sectionHeading);
    await expect(docTitle).toHaveValue(document.title);
    await docTitle.fill(localTitle);
    const paragraph = editor.getByText(originalBody, { exact: true });
    await paragraph.click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(` ${localBody}`);
    await expect(editor).toContainText(localBody);
    await page.getByRole('button', { name: '정보 패널 열기', exact: true }).click();
    await documentComment.fill(localComment);
    const details = page.getByLabel('문서 상세 정보', { exact: true });
    await details.getByRole('button', { name: '연결', exact: true }).click();
    const linkedIssue = details.locator('.docs-linked-issue').filter({ hasText: issue.title });
    await expect(linkedIssue).toContainText(assignee.name);
    await expect(linkedIssue).toContainText('진행 중');

    page.on('dialog', handleDialog);
    await linkedIssue.click();
    // Found by its title field: the dialog's name follows the saved title, which changes below.
    const drawer = issueDialog(page);
    await expect(drawer).toHaveAccessibleName(issue.title);
    const ticketTitle = drawer.getByRole('textbox', { name: '제목', exact: true });
    const ticketComment = drawer.getByRole('textbox', { name: '댓글 내용', exact: true });
    const closeTicket = drawer.getByRole('button', { name: '업무 상세 닫기', exact: true });
    await expect(drawer.locator('.issue-panel-breadcrumb')).toContainText(issueProject.name);
    await expect(closeTicket).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => drawer.evaluate(element => element.contains(window.document.activeElement))).toBe(true);
    await expect.poll(currentRoute).toEqual({ path: routePath, parameters: { section: sectionId, issue: issue.id } });
    await expect(docTitle).toHaveValue(localTitle);
    await expect(editor).toContainText(localBody);
    await expect(section).toHaveText(sectionHeading);
    expect(prompts).toEqual([]);

    // The ticket still has its own confirmation, even though the document stays mounted.
    // Titles autosave, so an unsaved ticket title is one whose save was turned down.
    const issuePath = `/api/issues/${issue.id}`;
    const rejectTitle = async (route: Route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      await route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: '합성 저장 거절' }) });
    };
    const issueApi = (url: URL) => url.pathname === issuePath;
    await page.route(issueApi, rejectTitle);
    // Keeps the original title, so the document's linked-issue row still finds it once this title is saved.
    const localTicketTitle = `${issue.title} 아직 저장하지 않은 제목`;
    const localTicketComment = '아직 보내지 않은 연결 업무의 댓글';
    await ticketTitle.fill(localTicketTitle);
    await ticketComment.fill(localTicketComment);
    await expect(issueSaveStatus(drawer)).toHaveText(/^저장하지 못했습니다/);
    await page.goBack();
    await expect.poll(() => prompts.length).toBe(1);
    expect(prompts[0]).toContain('제목·본문');
    await expect.poll(currentRoute).toEqual({ path: routePath, parameters: { section: sectionId, issue: issue.id } });
    await expect(ticketTitle).toHaveValue(localTicketTitle);
    await expect(ticketComment).toHaveValue(localTicketComment);
    await expect(docTitle).toHaveValue(localTitle);

    approve = true;
    await page.goBack();
    await expect(drawer).toHaveCount(0);
    await expect.poll(currentRoute).toEqual({ path: routePath, parameters: { section: sectionId } });
    await expect(linkedIssue).toBeFocused();
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('제목·본문');
    // The turned-down title was kept in this browser, so reopening restores it rather than dropping it; it then saves.
    await page.unroute(issueApi, rejectTitle);
    expect((await requests.get('/api/workspace').then(response => response.json()) as WorkspaceSnapshot)
      .issues.find(value => value.id === issue!.id)?.title).toBe(issue.title);
    await page.goForward();
    await expect.poll(currentRoute).toEqual({ path: routePath, parameters: { section: sectionId, issue: issue.id } });
    await expect(ticketTitle).toHaveValue(localTicketTitle);
    await expect(ticketComment).toHaveValue(localTicketComment);
    await waitIssueSaved(drawer);
    await expect(drawer).toHaveAccessibleName(localTicketTitle);
    await drawer.getByRole('button', { name: document.title, exact: true }).click();
    await expect(drawer).toHaveCount(0);
    await expect.poll(currentRoute).toEqual({ path: routePath, parameters: { section: sectionId } });
    expect(prompts).toHaveLength(2);
    await expect(linkedIssue).toBeVisible();
    await details.getByRole('button', { name: '댓글', exact: true }).click();
    await expect(documentComment).toHaveValue(localComment);
    await expect(docTitle).toHaveValue(localTitle);
    await expect(editor).toContainText(localBody);

    // Leaving the document is still guarded, and the approved departure stashes its drafts.
    await details.getByRole('button', { name: '문서 정보 패널 닫기', exact: true }).click();
    approve = false;
    await page.getByRole('button', { name: '메뉴 열기', exact: true }).click();
    const issueNavigation = issuesNavigation(page);
    await issueNavigation.click();
    await expect.poll(() => prompts.length).toBe(3);
    expect(prompts[2]).toContain('저장하지 않은 편집');
    await expect.poll(currentRoute).toEqual({ path: routePath, parameters: { section: sectionId } });
    await expect(docTitle).toHaveValue(localTitle);
    approve = true;
    await issueNavigation.click();
    await expect(page.locator('.documents-feature')).toHaveCount(0);
    await page.goBack();
    await expect.poll(currentRoute).toEqual({ path: routePath, parameters: { section: sectionId } });
    await expect(docTitle).toHaveValue(localTitle);
    await expect(editor).toContainText(localBody);
    await page.getByRole('button', { name: '정보 패널 열기', exact: true }).click();
    await expect(documentComment).toHaveValue(localComment);
    expect(prompts).toHaveLength(4);
  } finally {
    page.off('dialog', handleDialog);
    if (issue) await requests.delete(`/api/issues/${issue.id}`);
  }
});

test('고정 발행 문서 주소에 업무 상세를 열어도 발행 버전과 절을 유지한다', async ({ page, syntheticDocument }) => {
  test.setTimeout(60_000);
  const { document, requests, initialText } = syntheticDocument;
  const workspace = await (await requests.get('/api/workspace')).json() as WorkspaceSnapshot;
  const author = workspace.users.find(user => user.id === document.authorId);
  const reviewer = workspace.users.find(user => user.id !== document.authorId);
  const otherProject = workspace.projects.find(project => project.id !== document.projectId);
  if (!author || !reviewer || !document.projectId || !otherProject) throw new Error('고정 발행본을 검증할 합성 자료가 없습니다.');
  const path = `/api/documents/${document.id}/publication`;
  const sectionId = `published-${randomUUID()}`;
  const sectionHeading = '발행한 업무 결정';
  let issue: Issue | undefined;
  try {
    const response = await requests.post('/api/issues', { data: { projectId: otherProject.id, title: `${document.title} 발행 연결 업무` } });
    expect(response.status(), await response.text()).toBe(201);
    issue = await response.json() as Issue;
    const prepared = await requests.patch(`/api/documents/${document.id}`, {
      headers: { 'X-Actor-Id': author.id }, data: { expectedVersion: document.version, content: { type: 'doc', content: [
        { type: 'heading', attrs: { level: 2, sectionId }, content: [{ type: 'text', text: sectionHeading }] },
        richParagraph(initialText).content![0],
        { type: 'issueReference', attrs: { issueId: issue.id, label: issue.title } },
      ] } },
    });
    expect(prepared.status(), await prepared.text()).toBe(200);
    const state = await (await requests.get(path)).json() as DocumentPublicationView;
    const reviewResponse = await requests.post(path, { headers: { 'X-Actor-Id': author.id }, data: {
      action: 'request', reviewerId: reviewer.id, expectedVersion: state.version, workspaceGeneration: state.workspaceGeneration,
      expectedDocumentVersion: state.documentVersion,
    } });
    expect(reviewResponse.status(), await reviewResponse.text()).toBe(200);
    const review = await reviewResponse.json() as DocumentPublicationView;
    const publishResponse = await requests.post(path, { headers: { 'X-Actor-Id': reviewer.id }, data: {
      action: 'publish', expectedVersion: review.version, workspaceGeneration: review.workspaceGeneration,
    } });
    expect(publishResponse.status(), await publishResponse.text()).toBe(200);
    const release = await publishResponse.json() as DocumentPublicationView;
    const revision = release.publishedRevision;
    if (!revision) throw new Error('발행 검증에 사용할 저장본이 생성되지 않았습니다.');
    const publishedHash = documentSectionHash(document.id, sectionId, document.projectId, { kind: 'published', revisionId: revision.id });
    await page.goto(`/${publishedHash}&issue=${issue.id}`);
    const ticket = page.getByRole('dialog', { name: issue.title, exact: true });
    await expect(ticket.locator('.issue-panel-breadcrumb')).toContainText(otherProject.name);
    await expect.poll(() => Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.split('?')[1]))).toEqual({
      issue: issue.id, publication: 'published', revision: revision.id, section: sectionId,
    });
    await expect(ticket.getByRole('button', { name: '업무 상세 닫기', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(ticket).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).hash).toBe(publishedHash);
    const publishedContent = page.getByRole('region', { name: '발행 고정본 내용', exact: true });
    await expect(publishedContent).toContainText(initialText);
    await expect(publishedContent.getByRole('heading', { name: sectionHeading, exact: true })).toBeVisible();
  } finally { if (issue) await requests.delete(`/api/issues/${issue.id}`); }
});
