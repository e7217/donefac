import { randomUUID } from 'node:crypto';
import { expect, type APIResponse, type BrowserContext, type Page, type Response } from '@playwright/test';
import { documentSectionHash, isDocumentSectionId, parseDocumentHash } from '../../shared/document-sections';
import type { AuthSession, DocPage, DocumentPublicationView, LinkedDocumentCreationResult, WorkspaceSnapshot } from '../../shared/types';
import { runDocumentMenuAction } from '../browser/document-editor-helpers';

interface NativeKnowledgeFixture {
  projectId: string;
  issueId: string;
  issueKey: string;
  authorId: string;
  reviewerId: string;
}

const timeout = 25_000;

async function json<T>(response: APIResponse | Response, status = 200): Promise<T> {
  const body = await response.text();
  expect(response.status(), body).toBe(status);
  return JSON.parse(body) as T;
}

/** The page shows its account menu, and the session behind it belongs to the expected member. */
async function expectSignedInAs(page: Page, userId: string) {
  await expect(page.getByRole('button', { name: /^계정 메뉴: / })).toBeVisible({ timeout });
  const session = await json<AuthSession>(await page.context().request.get('/api/auth/session'));
  expect(session.status === 'authenticated' ? session.user.id : null).toBe(userId);
}

function nextWrite(page: Page, method: string, pathname: string) {
  return page.waitForResponse(response => new URL(response.url()).pathname === pathname && response.request().method() === method, { timeout });
}

export async function verifyNativeKnowledge(writer: BrowserContext, reader: BrowserContext, origin: string, fixture: NativeKnowledgeFixture) {
  const { projectId, issueId, issueKey, authorId, reviewerId } = fixture;
  expect(writer).not.toBe(reader);
  expect(authorId).not.toBe(reviewerId);
  const workspace = await json<WorkspaceSnapshot>(await writer.request.get(new URL('/api/workspace', origin).href));
  const issue = workspace.issues.find(candidate => candidate.id === issueId);
  if (!issue) throw new Error(`Native knowledge ticket ${issueKey} is missing from the protected workspace.`);
  expect(issue).toMatchObject({ projectId, key: issueKey });

  const prefix = `/#/${encodeURIComponent(projectId)}`;
  const publishedTitle = `${issueKey} 설계 결정 기록`;
  const searchTerm = `nativecheck${randomUUID().slice(0, 8)}`;
  const sectionTitle = '현장 검증 결과';
  const publishedBody = `계측기 영점 검증을 마쳤습니다. ${searchTerm}`;
  const draftTitle = `${publishedTitle} 후속 초안`;
  const draftBody = '다음 점검에서는 예비 장비도 확인합니다.';
  const source = await writer.newPage();
  const peer = await reader.newPage();
  try {
    await source.goto(new URL(`${prefix}/issues?${new URLSearchParams({ issue: issueId })}`, origin).href, { waitUntil: 'domcontentloaded', timeout });
    await expectSignedInAs(source, authorId);
    const ticket = source.getByRole('dialog', { name: issue.title, exact: true });
    const linked = ticket.getByRole('region', { name: '연결된 문서', exact: true });
    // A ticket without linked documents starts that section from its action bar.
    await ticket.getByRole('toolbar', { name: '업무 기능', exact: true }).getByRole('button', { name: '문서 연결', exact: true }).click({ timeout });
    await linked.getByRole('button', { name: '새 연결 문서 만들기', exact: true }).click({ timeout });
    const creator = source.getByRole('dialog', { name: '연결 문서 만들기', exact: true });
    await expect(creator.getByRole('combobox', { name: '공간', exact: true })).toHaveValue(projectId, { timeout });
    await creator.getByRole('textbox', { name: '문서 제목', exact: true }).fill(publishedTitle, { timeout });
    const created = nextWrite(source, 'POST', `/api/issues/${encodeURIComponent(issueId)}/documents`);
    await creator.getByRole('button', { name: '문서 만들기', exact: true }).click({ timeout });
    const { document, link } = await json<LinkedDocumentCreationResult>(await created, 201);
    const documentId = document.id;
    expect(document).toMatchObject({ projectId, title: publishedTitle, authorId });
    expect(link).toMatchObject({ issueId, documentId, kind: '관련 문서' });
    const route = `${prefix}/documents/${encodeURIComponent(documentId)}`;
    const publicationPath = `/api/documents/${encodeURIComponent(documentId)}/publication`;
    await linked.getByRole('button', { name: publishedTitle, exact: true }).click({ timeout });
    const editor = source.locator('.docs-prose');
    const title = source.getByRole('textbox', { name: '문서 제목', exact: true });
    const save = source.getByRole('button', { name: '저장', exact: true });
    const sourcePublication = source.getByRole('dialog', { name: '문서 검토·발행', exact: true });
    await expect(title).toHaveValue(publishedTitle, { timeout });
    await editor.fill('작업 전 장비 연결 상태를 확인했습니다.', { timeout });
    await editor.press('End', { timeout });
    await editor.press('Enter', { timeout });
    await source.getByLabel('문단 서식', { exact: true }).selectOption('h2', { timeout });
    await source.keyboard.insertText(sectionTitle);
    await editor.press('Enter', { timeout });
    await source.keyboard.insertText(publishedBody);
    const heading = editor.getByRole('heading', { name: sectionTitle, level: 2, exact: true });
    await expect(heading).toBeVisible({ timeout });
    await expect(editor).toContainText(publishedBody, { timeout });
    await source.getByRole('button', { name: '문서 목차', exact: true }).click({ timeout });
    const outline = source.getByRole('navigation', { name: '문서 제목', exact: true });
    await outline.getByRole('button', { name: `절 링크 만들기 ${sectionTitle}`, exact: true }).click({ timeout });
    const sectionId = await heading.getAttribute('data-document-section-id', { timeout });
    if (!isDocumentSectionId(sectionId)) throw new Error('Native knowledge editor did not create a valid document section ID.');
    await save.click({ timeout });
    await expect(source.locator('.docs-save-state')).toHaveText('저장됨', { timeout });

    const search = new URLSearchParams({ q: searchTerm, type: 'document', space: `project:${projectId}` });
    await peer.goto(new URL(`${prefix}/search?${search}`, origin).href, { waitUntil: 'domcontentloaded', timeout });
    await expectSignedInAs(peer, reviewerId);
    const result = peer.getByRole('region', { name: '검색 결과', exact: true })
      .getByRole('button', { name: `${publishedTitle} 문서 열기` });
    await expect(result).toContainText(searchTerm, { timeout });
    await result.click({ timeout });
    const foundHeading = peer.locator('.docs-prose').getByRole('heading', { name: sectionTitle, level: 2, exact: true });
    await expect(foundHeading).toBeFocused({ timeout });
    await expect(foundHeading).toHaveAttribute('data-document-section-id', sectionId, { timeout });
    expect(parseDocumentHash(new URL(peer.url()).hash)).toEqual({ id: documentId, sectionId });
    await expect(peer.locator('.docs-prose')).toContainText(publishedBody, { timeout });

    await runDocumentMenuAction(source, '검토·발행');
    await sourcePublication.getByLabel('검토자', { exact: true }).selectOption(reviewerId, { timeout });
    const requested = nextWrite(source, 'POST', publicationPath);
    await sourcePublication.getByRole('button', { name: '검토 요청 보내기', exact: true }).click({ timeout });
    const submission = await json<DocumentPublicationView>(await requested);
    const revisionId = submission.reviewRevision?.id;
    if (!revisionId) throw new Error('Native knowledge review did not return a frozen revision.');
    expect(submission.review).toMatchObject({ revisionId, requestedById: authorId, reviewerId });
    expect(submission.reviewRevision).toMatchObject({ title: publishedTitle, version: submission.documentVersion });
    await sourcePublication.getByRole('button', { name: '검토·발행 닫기', exact: true }).click({ timeout });
    await title.fill(draftTitle, { timeout });
    await editor.fill(draftBody, { timeout });
    const saved = nextWrite(source, 'PATCH', `/api/documents/${encodeURIComponent(documentId)}`);
    await save.click({ timeout });
    const draft = await json<DocPage>(await saved);
    expect(draft).toMatchObject({ id: documentId, title: draftTitle });
    expect(draft.plainText).toContain(draftBody);
    expect(draft.plainText).not.toContain(publishedBody);

    await peer.goto(new URL(route, origin).href, { waitUntil: 'domcontentloaded', timeout });
    await peer.reload({ waitUntil: 'domcontentloaded', timeout });
    await expect(peer.getByRole('textbox', { name: '문서 제목', exact: true })).toHaveValue(draftTitle, { timeout });
    await runDocumentMenuAction(peer, '검토·발행');
    const peerPublication = peer.getByRole('dialog', { name: '문서 검토·발행', exact: true });
    const publish = peerPublication.getByRole('button', { name: '검토본 발행', exact: true });
    await expect(publish).toBeDisabled({ timeout });
    await peerPublication.getByRole('button', { name: '검토본 불러오기', exact: true }).click({ timeout });
    const frozenReview = peerPublication.getByRole('region', { name: '검토 고정본 내용', exact: true });
    await expect(frozenReview).toContainText(publishedBody, { timeout });
    await expect(frozenReview).not.toContainText(draftBody, { timeout });
    const published = nextWrite(peer, 'POST', publicationPath);
    await publish.click({ timeout });
    const publication = await json<DocumentPublicationView>(await published);
    expect(publication.review).toBeNull();
    expect(publication.published).toMatchObject({ revisionId, publishedById: reviewerId, requestedById: authorId });

    const pin = new URLSearchParams({ publication: 'published', revision: revisionId });
    await source.goto(new URL(`${route}?${pin}`, origin).href, { waitUntil: 'domcontentloaded', timeout });
    const frozenPublication = sourcePublication.getByRole('region', { name: '발행 고정본 내용', exact: true });
    await expect(frozenPublication).toContainText(publishedTitle, { timeout });
    await expect(frozenPublication).toContainText(publishedBody, { timeout });
    await expect(frozenPublication).not.toContainText(draftBody, { timeout });
    await expect(frozenPublication.getByRole('heading', { name: sectionTitle, level: 2, exact: true }))
      .toHaveAttribute('data-document-section-id', sectionId, { timeout });

    const authorHeaders = { Origin: origin, 'X-Actor-Id': authorId };
    const secondReview = await json<DocumentPublicationView>(await writer.request.post(publicationPath, { headers: authorHeaders, data: {
      action: 'request', expectedVersion: publication.version, workspaceGeneration: publication.workspaceGeneration,
      expectedDocumentVersion: draft.version, reviewerId,
    } }));
    const secondRevisionId = secondReview.reviewRevision?.id;
    if (!secondRevisionId) throw new Error('Native knowledge did not freeze the second submission.');
    expect(secondRevisionId).not.toBe(revisionId);
    expect(secondReview.reviewRevision).toMatchObject({ title: draftTitle, version: draft.version });
    const notYetPublished = await reader.request.get(`${publicationPath}/snapshot?${new URLSearchParams({ kind: 'published', revisionId: secondRevisionId })}`);
    expect(notYetPublished.status()).toBe(409);
    const newDraft = { title: `${publishedTitle} 다음 회차`, body: '제안만 작성했고 아직 검토 요청을 보내지 않았습니다.' };
    await json<DocPage>(await writer.request.patch(`/api/documents/${encodeURIComponent(documentId)}`, { headers: authorHeaders, data: {
      expectedVersion: draft.version, title: newDraft.title,
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: newDraft.body }] }] },
    } }));
    const secondPublication = await json<DocumentPublicationView>(await reader.request.post(publicationPath, { headers: { Origin: origin, 'X-Actor-Id': reviewerId }, data: {
      action: 'publish', expectedVersion: secondReview.version, workspaceGeneration: secondReview.workspaceGeneration,
    } }));
    expect(secondPublication.published).toMatchObject({ revisionId: secondRevisionId, publishedById: reviewerId });
    const priorSection = documentSectionHash(documentId, sectionId, projectId, { kind: 'published', revisionId });
    await source.goto(new URL(`/${priorSection}`, origin).href, { waitUntil: 'domcontentloaded', timeout });
    await source.reload({ waitUntil: 'domcontentloaded', timeout });
    await expect(frozenPublication.getByRole('heading', { name: sectionTitle, level: 2, exact: true })).toBeFocused({ timeout });
    await expect(frozenPublication).toContainText(publishedBody, { timeout });
    await expect(frozenPublication).not.toContainText(draftBody, { timeout });
    await expect(frozenPublication).not.toContainText(newDraft.body, { timeout });
    return { projectId, issueId, linkId: link.id, documentId, revisionId, sectionId, authorId, reviewerId, publishedTitle, publishedBody,
      latest: { revisionId: secondRevisionId, title: draftTitle, body: draftBody }, draft: newDraft };
  } finally {
    await Promise.allSettled([source.close(), peer.close()]);
  }
}
