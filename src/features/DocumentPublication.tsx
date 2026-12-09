'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, FileCheck2, FileText, GitCompareArrows, Plus, RefreshCw, Send, X } from 'lucide-react';
import { documentPlainText, ISSUE_SUMMARY_GROUP_LABELS, isIssueSummaryGroupBy, isLiveDocumentInclude } from '../../shared/document-nodes';
import { documentSectionHash } from '../../shared/document-sections';
import {
  MAX_DOCUMENT_REVIEWERS,
  type DocPage,
  type DocRevision,
  type DocumentPublicationComparison,
  type DocumentPublicationTarget,
  type DocumentPublicationView,
  type DocumentReviewApproval,
  type DocumentReviewParticipant,
  type FeatureProps,
  type RichContent,
  type WorkspaceSnapshot,
} from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { afterAcceptedNavigation, isDocumentPreservedByNavigation } from '../lib/navigation';
import { DocumentBlocksProvider, ReadonlyDocumentContent } from './DocumentBlocks';
import { DocumentComparisonContent } from './DocumentHistory';
import { Button } from '@/src/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/src/components/ui/native-select';
import { Textarea } from '@/src/components/ui/textarea';
import { formatRevisionTime } from '../../shared/document-revision-label';
import './document-publication.css';

const noteClass = 'min-h-[84px] font-normal';
/* Review and request actions fill the row on narrow screens. */
const actionButtonClass = 'max-[600px]:flex-[1_1_100%]';

export interface DocumentPublicationProps {
  data: WorkspaceSnapshot;
  document: DocPage;
  actorId: string;
  canRequest: boolean;
  onClose: () => void;
  notify: FeatureProps['notify'];
  refreshDocument?: () => Promise<void>;
  initialSnapshot?: DocumentPublicationTarget | null;
  projectId?: string;
  sectionId?: string | null;
  covered?: boolean;
}

type Action = 'request' | 'approve' | 'publish' | 'request_changes' | 'withdraw';
type SnapshotKind = DocumentPublicationTarget['kind'];
type ReviewerField = { key: number; reviewerId: string };
const INITIAL_REVIEWER_FIELDS: ReviewerField[] = [{ key: 0, reviewerId: '' }];
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : '문서 검토 상태를 처리하지 못했습니다.';
const timestamp = (value: string) => new Date(value).toLocaleString('ko-KR');

/** Resolve live includes to their saved labels while keeping immutable revision includes readable. */
function snapshotContent(node: RichContent): RichContent {
  if (node.type === 'documentLabelList' || node.type === 'documentChildList') {
    return { type: 'paragraph', content: [{ type: 'text', text: `${documentPlainText(node)} · 이 저장본에는 목록 조건이 보관됩니다.` }] };
  }
  if (node.type === 'documentPropertyReport') {
    return { type: 'paragraph', content: [{ type: 'text', text: `${documentPlainText(node)} · 이 저장본에는 보고서 조건이 보관됩니다.` }] };
  }
  if (node.type === 'issueSummary') {
    const label = typeof node.attrs?.label === 'string' ? node.attrs.label : '';
    const projectId = typeof node.attrs?.projectId === 'string' ? node.attrs.projectId : '';
    const groupBy = isIssueSummaryGroupBy(node.attrs?.groupBy) ? node.attrs.groupBy : 'status';
    return {
      type: 'paragraph',
      content: [{ type: 'text', text: `업무 현황 · ${label || projectId || '이름 없음'} · ${ISSUE_SUMMARY_GROUP_LABELS[groupBy]} 기준 · 이 저장본에는 집계 설정이 보관됩니다.` }],
    };
  }
  if (node.type === 'issueList') {
    const label = typeof node.attrs?.label === 'string' ? node.attrs.label : '';
    const projectId = typeof node.attrs?.projectId === 'string' ? node.attrs.projectId : '';
    return {
      type: 'paragraph',
      content: [{ type: 'text', text: `업무 목록 · ${label || projectId || '이름 없음'} · 이 저장본에는 목록 조건이 보관됩니다.` }],
    };
  }
  if (isLiveDocumentInclude(node.type)) {
    const label = typeof node.attrs?.label === 'string' ? node.attrs.label : '';
    const id = typeof node.attrs?.documentId === 'string' ? node.attrs.documentId : '';
    const referenceLabel = node.type === 'documentExcerptInclude' ? '문서 발췌 포함' : '포함 문서';
    return {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: `${referenceLabel}: ${label || id || '이름 없음'}${label && id ? ` (${id})` : ''} · 이 저장본에는 포함 대상의 본문이 고정되어 있지 않습니다.`,
        },
      ],
    };
  }
  return node.content ? { ...node, content: node.content.map(snapshotContent) } : node;
}

function ReviewParticipants({ participants, changesRequested, published, person }: {
  participants: DocumentReviewParticipant[];
  changesRequested?: DocumentReviewApproval | null;
  published?: boolean;
  person: (id: string) => string;
}) {
  const approved = participants.filter(({ approval }) => approval).length;
  return (
    <>
      {!published && <p className="document-publication-review-progress" role="status">승인 {approved}/{participants.length}</p>}
      <ul className="document-publication-participants" role="list" aria-label={published ? '승인 기록' : '검토자별 상태'}>
        {participants.map(({ reviewerId, approval }) => {
          const changes = changesRequested?.byId === reviewerId ? changesRequested : null;
          const decision = approval ?? changes;
          const status = approval ? '승인' : changes ? '수정 요청' : changesRequested ? '검토 종료' : '대기';
          return (
            <li key={reviewerId}>
              <div className="document-publication-participant">
                <strong>{person(reviewerId)}</strong>
                <span className={approval ? 'is-approved' : changes ? 'is-changes' : undefined}>{status}</span>
              </div>
              {decision && <time dateTime={decision.at}>{timestamp(decision.at)}</time>}
              {decision?.note && <p className="document-publication-note">{decision.note}</p>}
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function DocumentPublication(props: DocumentPublicationProps) {
  const target = props.initialSnapshot;
  return <PublicationDialog key={`${props.document.id}:${props.actorId}:${target?.kind ?? ''}:${target?.revisionId ?? ''}`} {...props} />;
}

function PublicationDialog({
  data,
  document: page,
  actorId,
  canRequest,
  onClose,
  notify,
  refreshDocument,
  initialSnapshot,
  projectId,
  sectionId,
  covered = false,
}: DocumentPublicationProps) {
  const titleId = useId();
  const [view, setView] = useState<DocumentPublicationView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState('');
  const [needsReload, setNeedsReload] = useState(false);
  const [reviewerFields, setReviewerFields] = useState(INITIAL_REVIEWER_FIELDS);
  const [requestNote, setRequestNote] = useState('');
  const [resultNote, setResultNote] = useState('');
  const [reviewSnapshot, setReviewSnapshot] = useState<DocRevision | null>(null);
  const [publishedSnapshot, setPublishedSnapshot] = useState<DocRevision | null>(null);
  const [snapshotGenerations, setSnapshotGenerations] = useState<
    Partial<Record<SnapshotKind, string | null>>
  >({});
  const [snapshotKind, setSnapshotKind] = useState<SnapshotKind | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState<SnapshotKind | null>(null);
  const [snapshotError, setSnapshotError] = useState('');
  const [comparison, setComparison] = useState<DocumentPublicationComparison | null>(null);
  const [comparisonLoading, setComparisonLoading] = useState(false);
  const [comparisonError, setComparisonError] = useState('');
  const dialog = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const comparisonButton = useRef<HTMLButtonElement>(null);
  const comparisonHeading = useRef<HTMLHeadingElement>(null);
  const nextReviewerFieldKey = useRef(1);
  const reviewerFieldFocus = useRef<number | null>(null);
  const wasCovered = useRef(covered);
  const active = useRef(true);
  const pending = useRef(false);
  const dirty = useRef(false);
  const summaryRequest = useRef<AbortController | null>(null);
  const snapshotRequest = useRef<AbortController | null>(null);
  const comparisonRequest = useRef<AbortController | null>(null);
  const initialSnapshotAttempted = useRef(false);
  const transitionRequest = useRef<AbortController | null>(null);
  const refreshDocumentRef = useRef(refreshDocument);
  const users = data.users.filter((user) => user.id !== actorId);
  const reviewerIds = reviewerFields.map(({ reviewerId }) => reviewerId);
  const availableReviewerIds = new Set(users.map(({ id }) => id));
  const reviewerSelectionValid = new Set(reviewerIds).size === reviewerIds.length &&
    reviewerIds.every((id) => availableReviewerIds.has(id));
  const canAddReviewer = reviewerFields.length < Math.min(MAX_DOCUMENT_REVIEWERS, users.length);
  const person = (id: string) =>
    data.users.find((user) => user.id === id)?.name ?? '현재 목록에 없는 팀원';

  const resetComparison = useCallback(() => {
    comparisonRequest.current?.abort();
    comparisonRequest.current = null;
    setComparison(null);
    setComparisonLoading(false);
    setComparisonError('');
  }, []);

  const closeComparison = useCallback(() => {
    resetComparison();
    requestAnimationFrame(() => comparisonButton.current?.focus());
  }, [resetComparison]);

  const resetNotes = useCallback(() => {
    setReviewerFields(INITIAL_REVIEWER_FIELDS);
    setRequestNote('');
    setResultNote('');
    dirty.current = false;
  }, []);

  function updateInputs(next: { reviewerFields?: ReviewerField[]; requestNote?: string; resultNote?: string }) {
    const fields = next.reviewerFields ?? reviewerFields;
    const requestText = next.requestNote ?? requestNote;
    const resultText = next.resultNote ?? resultNote;
    if (next.reviewerFields !== undefined) setReviewerFields(fields);
    if (next.requestNote !== undefined) setRequestNote(requestText);
    if (next.resultNote !== undefined) setResultNote(resultText);
    dirty.current = Boolean(fields.length > 1 || fields.some(({ reviewerId }) => reviewerId) || requestText || resultText);
  }

  useLayoutEffect(() => {
    const key = reviewerFieldFocus.current;
    if (key === null) return;
    reviewerFieldFocus.current = null;
    const target = dialog.current?.querySelector(`select[data-reviewer-field="${key}"]`);
    if (target instanceof HTMLSelectElement) target.focus();
  }, [reviewerFields]);

  function updateReviewer(key: number, reviewerId: string) {
    if (reviewerId && reviewerFields.some(field => field.key !== key && field.reviewerId === reviewerId)) return;
    updateInputs({ reviewerFields: reviewerFields.map(field => field.key === key ? { key, reviewerId } : field) });
  }

  function addReviewer() {
    if (!canAddReviewer) return;
    const key = nextReviewerFieldKey.current++;
    reviewerFieldFocus.current = key;
    updateInputs({ reviewerFields: [...reviewerFields, { key, reviewerId: '' }] });
  }

  function removeReviewer(index: number) {
    reviewerFieldFocus.current = reviewerFields[index - 1].key;
    updateInputs({ reviewerFields: reviewerFields.filter((_, fieldIndex) => fieldIndex !== index) });
  }

  const load = useCallback(
    async (refresh = false) => {
      if (pending.current) return;
      resetComparison();
      summaryRequest.current?.abort();
      const controller = new AbortController();
      summaryRequest.current = controller;
      setLoading(true);
      try {
        if (refresh && refreshDocumentRef.current) await refreshDocumentRef.current();
        if (!active.current || controller.signal.aborted) return;
        const result = await api<DocumentPublicationView>(
          `/documents/${encodeURIComponent(page.id)}/publication`,
          {
            signal: controller.signal,
            headers: { 'X-Actor-Id': actorId },
          },
        );
        if (!active.current || controller.signal.aborted) return;
        setView(result);
        setError('');
        setNeedsReload(false);
      } catch (cause) {
        if (active.current && !controller.signal.aborted)
          setError(`${messageOf(cause)} 작성한 메모와 이전 상태는 유지됩니다.`);
      } finally {
        if (active.current && !controller.signal.aborted) setLoading(false);
      }
    },
    [actorId, page.id, resetComparison],
  );

  useEffect(() => {
    refreshDocumentRef.current = refreshDocument;
  }, [refreshDocument]);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      summaryRequest.current?.abort();
      snapshotRequest.current?.abort();
      comparisonRequest.current?.abort();
      transitionRequest.current?.abort();
    };
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const previous = window.document.activeElement;
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useLayoutEffect(() => {
    const focused = window.document.activeElement;
    if (comparison && !covered && (focused === comparisonButton.current || focused === window.document.body)) {
      comparisonHeading.current?.focus();
    }
  }, [comparison, covered]);

  useEffect(() => {
    const revealed = wasCovered.current && !covered;
    wasCovered.current = covered;
    if (!revealed) return;
    const frame = requestAnimationFrame(() => {
      if (!dialog.current?.contains(window.document.activeElement)) closeButton.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [covered]);

  useEffect(() => {
    const navigate = (event: Event) => {
      if (event.defaultPrevented || isDocumentPreservedByNavigation(event, page.id)) return;
      if (pending.current) {
        event.preventDefault();
        notify('문서 검토 처리가 끝난 뒤 이동해 주세요.', 'error');
        return;
      }
      if (dirty.current && !window.confirm('보내지 않은 검토자 선택과 메모를 버리고 이동할까요?')) {
        event.preventDefault();
        return;
      }
      afterAcceptedNavigation(event, () => {
        resetNotes();
        onClose();
      });
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (pending.current || dirty.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('donefac:navigate', navigate);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('donefac:navigate', navigate);
      window.removeEventListener('beforeunload', unload);
    };
  }, [notify, onClose, page.id, resetNotes]);

  const close = useCallback(() => {
    if (pending.current) {
      notify('문서 검토 처리가 끝난 뒤 닫아 주세요.', 'error');
      return;
    }
    if (dirty.current && !window.confirm('보내지 않은 검토자 선택과 메모를 버리고 닫을까요?')) return;
    resetNotes();
    onClose();
  }, [notify, onClose, resetNotes]);

  useEffect(() => {
    if (covered) return;
    function keyboard(event: KeyboardEvent) {
      const modal = dialog.current;
      if (!modal) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (comparison || comparisonLoading) closeComparison();
        else close();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...modal.querySelectorAll<HTMLElement>(
        'button:not(:disabled),select:not(:disabled),textarea:not(:disabled),input:not(:disabled),a[href],[tabindex="0"]',
      )].filter(element => element.getClientRects().length > 0);
      const first = focusable[0], last = focusable.at(-1);
      const focused = window.document.activeElement;
      if (!first || !last || focused === modal || !modal.contains(focused) ||
        (event.shiftKey ? focused === first : focused === last)) {
        event.preventDefault();
        (event.shiftKey ? last ?? modal : first ?? modal).focus();
      }
    }
    window.addEventListener('keydown', keyboard, true);
    return () => window.removeEventListener('keydown', keyboard, true);
  }, [close, closeComparison, comparison, comparisonLoading, covered]);

  const fetchSnapshot = useCallback(async ({kind,revisionId}:DocumentPublicationTarget, generation:string|null) => {
    snapshotRequest.current?.abort();
    const controller = new AbortController();
    snapshotRequest.current = controller;
    setSnapshotLoading(kind);
    setSnapshotError('');
    try {
      const result = await api<DocRevision>(
        `/documents/${encodeURIComponent(page.id)}/publication/snapshot?kind=${kind}&revisionId=${encodeURIComponent(revisionId)}`,
        {
          signal: controller.signal,
          headers: { 'X-Actor-Id': actorId },
        },
      );
      if (!active.current || controller.signal.aborted) return;
      if (result.id !== revisionId || result.documentId !== page.id)
        throw new Error('요청한 저장본과 응답이 일치하지 않습니다. 최신 상태를 확인해 주세요.');
      if (kind === 'review') setReviewSnapshot(result);
      else setPublishedSnapshot(result);
      setSnapshotGenerations((previous) => ({ ...previous, [kind]: generation }));
      setSnapshotKind(kind);
    } catch (cause) {
      if (!active.current || controller.signal.aborted) return;
      setSnapshotError(messageOf(cause));
      if (cause instanceof ApiError && (cause.status === 409 || cause.status === 404)) {
        resetComparison();
        setNeedsReload(true);
      }
    } finally {
      if (active.current && !controller.signal.aborted) setSnapshotLoading(null);
    }
  }, [actorId, page.id, resetComparison]);

  function loadSnapshot(kind: SnapshotKind) {
    if (!view || pending.current) return;
    const revisionId = kind === 'review' ? view.review?.revisionId : view.published?.revisionId;
    if (!revisionId) return;
    const cached = kind === 'review' ? reviewSnapshot : publishedSnapshot;
    if (cached?.id === revisionId && snapshotGenerations[kind] === view.workspaceGeneration) {
      setSnapshotKind(kind);
      setSnapshotError('');
      return;
    }
    void fetchSnapshot({kind,revisionId},view.workspaceGeneration);
  }

  useEffect(() => {
    if (!initialSnapshot || !view || loading || initialSnapshotAttempted.current) return;
    const timer = setTimeout(() => {
      initialSnapshotAttempted.current = true;
      if (initialSnapshot.kind === 'review' && view.review?.revisionId !== initialSnapshot.revisionId) {
        setSnapshotError('링크가 가리킨 저장본이 현재 상태에서 변경되었습니다. 필요한 경우 현재 저장본을 선택해 주세요.');
        return;
      }
      void fetchSnapshot(initialSnapshot,view.workspaceGeneration);
    },0);
    return () => clearTimeout(timer);
  }, [initialSnapshot,view,loading,fetchSnapshot]);

  const requestOutdated = Boolean(view && view.documentVersion > page.version);
  const reviewLoaded = Boolean(
    view?.review &&
      reviewSnapshot?.id === view.review.revisionId &&
      snapshotGenerations.review === view.workspaceGeneration,
  );
  const reviewParticipants = view?.review?.reviewers;
  const currentParticipant = reviewParticipants?.find((participant) => participant.reviewerId === actorId);
  const isReviewer = reviewParticipants ? Boolean(currentParticipant) : view?.review?.reviewerId === actorId;
  const canReview = Boolean(view?.review && isReviewer && !view.review.changesRequested && !currentParticipant?.approval);
  const isRequester = Boolean(view?.review && view.review.requestedById === actorId);
  const actionsDisabled = !view || loading || Boolean(busy) || needsReload;

  async function loadComparison() {
    if (!view?.review || !view.published || actionsDisabled || pending.current || comparisonRequest.current) return;
    if (comparison) {
      comparisonHeading.current?.focus();
      return;
    }
    const { version, workspaceGeneration, review, published } = view;
    const query = new URLSearchParams({
      expectedVersion: String(version), workspaceGeneration: workspaceGeneration ?? '',
      publishedRevisionId: published.revisionId, reviewRevisionId: review.revisionId,
    });
    const controller = new AbortController();
    comparisonRequest.current = controller;
    setComparisonLoading(true);
    setComparisonError('');
    try {
      const result = await api<DocumentPublicationComparison>(
        `/documents/${encodeURIComponent(page.id)}/publication/comparison?${query}`, {
          signal: controller.signal,
          headers: { 'X-Actor-Id': actorId },
        },
      );
      if (!active.current || controller.signal.aborted) return;
      if (result.version !== version || result.workspaceGeneration !== workspaceGeneration ||
          result.published?.id !== published.revisionId || result.review?.id !== review.revisionId ||
          result.published.documentId !== page.id || result.review.documentId !== page.id) {
        setNeedsReload(true);
        throw new Error('선택한 발행본과 검토본을 확인할 수 없습니다. 최신 정보를 불러와 주세요.');
      }
      setComparison(result);
    } catch (cause) {
      if (!active.current || controller.signal.aborted) return;
      setComparisonError(messageOf(cause));
      if (cause instanceof ApiError && (cause.status === 409 || cause.status === 404)) setNeedsReload(true);
    } finally {
      if (active.current && comparisonRequest.current === controller) {
        comparisonRequest.current = null;
        setComparisonLoading(false);
      }
    }
  }

  async function transition(action: Action) {
    if (!view || actionsDisabled || pending.current) return;
    if (action === 'request' && (!canRequest || requestOutdated || !reviewerSelectionValid)) return;
    const sendingDecision = action === 'approve' || action === 'publish' || action === 'request_changes';
    if (sendingDecision && (!canReview || !reviewLoaded)) return;
    if (action === 'request_changes' && !resultNote.trim()) return;
    if (action === 'withdraw' && !isRequester) return;
    if (
      action === 'withdraw' &&
      !window.confirm('현재 검토 요청을 철회할까요? 기존 발행본은 유지됩니다.')
    )
      return;
    resetComparison();
    pending.current = true;
    setBusy(action);
    setError('');
    const controller = new AbortController();
    transitionRequest.current = controller;
    try {
      const result = await api<DocumentPublicationView>(
        `/documents/${encodeURIComponent(page.id)}/publication`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: { 'X-Actor-Id': actorId },
          body: JSON.stringify({
            action,
            expectedVersion: view.version,
            workspaceGeneration: view.workspaceGeneration,
            ...(action === 'request'
              ? { expectedDocumentVersion: page.version, reviewerIds, note: requestNote }
              : {}),
            ...(sendingDecision ? { note: resultNote } : {}),
          }),
        },
      );
      if (!active.current || controller.signal.aborted) return;
      setView(result);
      setNeedsReload(false);
      if (action === 'approve' && !result.review && reviewSnapshot && result.published?.revisionId === reviewSnapshot.id) {
        setPublishedSnapshot(reviewSnapshot);
        setSnapshotGenerations(previous => ({ ...previous, published: result.workspaceGeneration }));
        setSnapshotKind('published');
      }
      resetNotes();
      window.dispatchEvent(new Event('donefac:publication-changed'));
      notify({
        request: '저장된 문서의 검토를 요청했습니다.',
        approve: result.review ? '문서 검토를 승인했습니다.' : '검토본을 발행했습니다.',
        publish: '검토본을 발행했습니다.',
        request_changes: '수정을 요청했습니다.',
        withdraw: '검토 요청을 철회했습니다.',
      }[action]);
    } catch (cause) {
      if (!active.current || controller.signal.aborted) return;
      const ambiguous = !(cause instanceof ApiError) || cause.status >= 500;
      if (ambiguous || (cause instanceof ApiError && (cause.status === 409 || cause.status === 404)))
        setNeedsReload(true);
      setError(
        `${messageOf(cause)} ${ambiguous ? '처리 결과를 최신 정보에서 확인해 주세요.' : '작성한 메모는 유지됩니다.'}`,
      );
    } finally {
      if (active.current && !controller.signal.aborted) {
        pending.current = false;
        setBusy(null);
      }
    }
  }

  const selectedSnapshot =
    snapshotKind === 'review' ? reviewSnapshot : snapshotKind === 'published' ? publishedSnapshot : null;
  const renderedContent = useMemo(
    () => (selectedSnapshot ? snapshotContent(selectedSnapshot.content) : null),
    [selectedSnapshot],
  );
  const pinnedId = snapshotKind === 'review' ? view?.review?.revisionId : view?.published?.revisionId;
  const sameGeneration = snapshotKind !== null && snapshotGenerations[snapshotKind] === view?.workspaceGeneration;
  const previousSnapshot = Boolean(selectedSnapshot && (selectedSnapshot.id !== pinnedId || !sameGeneration));
  const canLinkSection = sameGeneration && (snapshotKind === 'published' || !previousSnapshot);
  const frozenData = useMemo(() => ({ ...data, documents: [], issues: [] }), [data]);
  const noNavigation = useCallback(() => {}, []);
  if (typeof window === 'undefined') return null;

  return createPortal(
    <div
      className="document-publication-backdrop"
      inert={covered}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <section
        ref={dialog}
        className="document-publication-dialog"
        role="dialog"
        aria-modal={covered ? undefined : true}
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="document-publication-header">
          <div>
            <h2 id={titleId}>
              <FileCheck2 size={21} aria-hidden="true" />
              문서 검토·발행
            </h2>
            <p>{page.title}</p>
          </div>
          <Button
            ref={closeButton}
            type="button"
            variant="ghost"
            size="icon"
            aria-label="검토·발행 닫기"
            onClick={close}
          >
            <X className="size-5" aria-hidden="true" />
          </Button>
        </header>
        <div className="document-publication-content">
          <div className="document-publication-toolbar">
            <span>현재 편집기에 열린 저장본</span>
            <Button
              type="button"
              variant="ghost"
              aria-label="검토·발행 최신 정보"
              disabled={loading || Boolean(busy)}
              onClick={() => void load(true)}
            >
              <RefreshCw aria-hidden="true" />
              {loading ? '불러오는 중…' : '최신 정보'}
            </Button>
          </div>
          {error && (
            <p className="document-publication-error" role="alert">
              {error}
            </p>
          )}
          {needsReload && (
            <p className="document-publication-warning" role="status">
              상태가 바뀌었거나 처리 결과를 확인해야 합니다. 메모는 유지됩니다. 최신 정보를 불러온 후
              진행하세요.
            </p>
          )}
          {!view && loading && <p role="status">문서 검토 상태를 불러오는 중…</p>}

          {view && (
            <>
              <div className="document-publication-state-grid">
                <section className="document-publication-state" aria-label="현재 검토 요청">
                  <h3>
                    <FileText size={17} aria-hidden="true" />
                    {view.review?.changesRequested
                      ? '수정 요청됨'
                      : view.review
                        ? '검토 대기'
                        : '검토 요청 없음'}
                  </h3>
                  {view.review ? (
                    <>
                      <strong>{view.reviewRevision?.title ?? '검토 요청 당시 저장본'}</strong>
                      <p>{view.reviewRevision ? `${formatRevisionTime(view.reviewRevision.createdAt)} 저장본` : '저장본 확인 필요'}</p>
                      <dl>
                        <div>
                          <dt>요청자</dt>
                          <dd>{person(view.review.requestedById)}</dd>
                        </div>
                        {!reviewParticipants && (
                          <div>
                            <dt>검토자</dt>
                            <dd>{person(view.review.reviewerId)}</dd>
                          </div>
                        )}
                        <div>
                          <dt>요청 시각</dt>
                          <dd>{timestamp(view.review.requestedAt)}</dd>
                        </div>
                      </dl>
                      {view.review.note && (
                        <p className="document-publication-note">{view.review.note}</p>
                      )}
                      {reviewParticipants && (
                        <ReviewParticipants participants={reviewParticipants} changesRequested={view.review.changesRequested} person={person} />
                      )}
                      {!reviewParticipants && view.review.changesRequested && (
                        <div className="document-publication-changes">
                          <strong>{person(view.review.changesRequested.byId)}의 수정 요청</strong>
                          <time>{timestamp(view.review.changesRequested.at)}</time>
                          <p>{view.review.changesRequested.note}</p>
                        </div>
                      )}
                      <div className="document-publication-snapshot-actions">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={Boolean(busy) || Boolean(snapshotLoading) || loading}
                          onClick={() => void loadSnapshot('review')}
                        >
                          검토본 불러오기
                        </Button>
                        {view.published && <Button
                          ref={comparisonButton}
                          type="button"
                          variant="outline"
                          disabled={actionsDisabled}
                          aria-disabled={comparisonLoading || undefined}
                          aria-expanded={Boolean(comparison)}
                          onClick={() => void loadComparison()}
                        >
                          <GitCompareArrows aria-hidden="true" />발행본과 비교
                        </Button>}
                      </div>
                    </>
                  ) : (
                    <p>저장한 문서를 다른 팀원에게 검토 요청할 수 있습니다.</p>
                  )}
                </section>
                <section className="document-publication-state is-published" aria-label="기존 발행본">
                  <h3>
                    <CheckCircle2 size={17} aria-hidden="true" />
                    발행본
                  </h3>
                  {view.published ? (
                    <>
                      <strong>{view.publishedRevision?.title ?? '발행 당시 저장본'}</strong>
                      <p>{view.publishedRevision ? `${formatRevisionTime(view.publishedRevision.createdAt)} 저장본` : '저장본 확인 필요'}</p>
                      <dl>
                        <div>
                          <dt>발행자</dt>
                          <dd>{person(view.published.publishedById)}</dd>
                        </div>
                        <div>
                          <dt>발행 시각</dt>
                          <dd>{timestamp(view.published.publishedAt)}</dd>
                        </div>
                      </dl>
                      {view.published.approvals ? (
                        <ReviewParticipants published participants={view.published.approvals.map(approval => ({ reviewerId: approval.byId, approval }))} person={person} />
                      ) : view.published.note && <p className="document-publication-note">{view.published.note}</p>}
                      <Button
                        type="button"
                        variant="outline"
                        disabled={Boolean(busy) || Boolean(snapshotLoading) || loading}
                        onClick={() => void loadSnapshot('published')}
                      >
                        발행본 불러오기
                      </Button>
                    </>
                  ) : (
                    <p>아직 발행한 저장본이 없습니다.</p>
                  )}
                  <p className="document-publication-help">
                    초안 수정과 새 검토 중에도 기존 발행본은 유지됩니다.
                  </p>
                </section>
              </div>

              {comparisonLoading && <p role="status">발행본과 검토본을 불러오는 중…</p>}
              {comparisonError && <p className="document-publication-error" role="alert">{comparisonError}</p>}
              {comparison && <section className="document-publication-comparison" aria-label="발행본과 검토본 비교">
                <header>
                  <h3 ref={comparisonHeading} tabIndex={-1}>발행본과 검토본 비교</h3>
                  <Button type="button" variant="outline" onClick={closeComparison}>비교 닫기</Button>
                </header>
                <DocumentComparisonContent
                  key={`${comparison.published.id}:${comparison.review.id}`}
                  before={comparison.published}
                  after={comparison.review}
                  beforeLabel={`발행본 · ${formatRevisionTime(comparison.published.createdAt)}`}
                  afterLabel={`검토본 · ${formatRevisionTime(comparison.review.createdAt)}`}
                />
              </section>}

              {canReview && (
                <section className="document-publication-review-actions" aria-label="검토 결과 보내기">
                  <h3>검토 결과</h3>
                  <p>검토 요청 당시 저장본을 불러와 확인한 뒤 결과를 보내세요.</p>
                  {reviewParticipants && <p>지정한 검토자가 모두 승인하면 이 검토본을 발행합니다.</p>}
                  <fieldset disabled={actionsDisabled}>
                    <label>
                      검토 결과 메모
                      <Textarea
                        className={noteClass}
                        aria-label="검토 결과 메모"
                        value={resultNote}
                        onChange={(event) => updateInputs({ resultNote: event.target.value })}
                        maxLength={2000}
                        rows={3}
                        placeholder={reviewParticipants ? '승인 메모를 남기거나 수정할 내용을 적어 주세요.' : '발행 메모를 남기거나 수정할 내용을 적어 주세요.'}
                      />
                    </label>
                    <div className="document-publication-actions">
                      <Button
                        type="button"
                        variant="outline"
                        className={actionButtonClass}
                        disabled={!reviewLoaded || !resultNote.trim()}
                        onClick={() => void transition('request_changes')}
                      >
                        수정 요청 보내기
                      </Button>
                      <Button
                        type="button"
                        className={actionButtonClass}
                        disabled={!reviewLoaded}
                        onClick={() => void transition(reviewParticipants ? 'approve' : 'publish')}
                      >
                        <CheckCircle2 aria-hidden="true" />
                        {reviewParticipants ? '승인' : '검토본 발행'}
                      </Button>
                    </div>
                    {!reviewLoaded && (
                      <p className="document-publication-help">
                        먼저 ‘검토본 불러오기’로 이번 검토본을 확인하세요.
                      </p>
                    )}
                  </fieldset>
                </section>
              )}
              {!canReview && resultNote && (
                <section className="document-publication-review-actions" aria-label="작성한 검토 결과 메모">
                  <label>
                    작성한 검토 결과 메모
                    <Textarea className={noteClass} value={resultNote} readOnly rows={3} />
                  </label>
                </section>
              )}

              {view.review && isRequester && (
                <div className="document-publication-withdraw">
                  <span>본인이 요청한 검토입니다.</span>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={actionsDisabled}
                    onClick={() => void transition('withdraw')}
                  >
                    검토 요청 철회
                  </Button>
                </div>
              )}
              {view.review && !isReviewer && !isRequester && (
                <p className="document-publication-help">
                  지정된 검토자가 검토 결과를 보낼 수 있습니다.
                </p>
              )}

              {(!view.review || Boolean(view.review.changesRequested)) && (
                <section className="document-publication-request" aria-label="문서 검토 요청">
                  <h3>{view.review?.changesRequested ? '수정한 문서 다시 요청' : '새 검토 요청'}</h3>
                  <p>현재 편집기에 열린 저장본을 고정해 검토를 요청합니다.</p>
                  {!canRequest && (
                    <p className="document-publication-warning">
                      현재 편집을 저장한 뒤 검토를 요청하세요.
                    </p>
                  )}
                  {requestOutdated && (
                    <p className="document-publication-warning">
                      서버에 더 최신 문서가 있습니다. 최신 정보를 불러와 문서 버전을 확인한 뒤
                      요청하세요.
                    </p>
                  )}
                  <fieldset disabled={actionsDisabled || !canRequest || requestOutdated}>
                    <div className="document-publication-reviewer-fields">
                      {reviewerFields.map(({ key, reviewerId }, index) => {
                        const label = index === 0 ? '검토자' : `추가 검토자 ${index}`;
                        return (
                          <div className="document-publication-reviewer-field" key={key}>
                            <label>
                              {label}
                              <NativeSelect
                                wrapperClassName="w-full"
                                className="font-normal"
                                aria-label={label}
                                data-reviewer-field={key}
                                value={reviewerId}
                                onChange={(event) => updateReviewer(key, event.target.value)}
                              >
                                <NativeSelectOption value="">다른 팀원을 선택하세요</NativeSelectOption>
                                {reviewerId && !availableReviewerIds.has(reviewerId) && (
                                  <NativeSelectOption value={reviewerId}>현재 목록에 없는 팀원</NativeSelectOption>
                                )}
                                {users.map((user) => (
                                  <NativeSelectOption key={user.id} value={user.id} disabled={user.id !== reviewerId && reviewerIds.includes(user.id)}>
                                    {user.name}
                                  </NativeSelectOption>
                                ))}
                              </NativeSelect>
                            </label>
                            {index > 0 && (
                              <Button type="button" variant="ghost" size="icon" aria-label={`${label} 삭제`} onClick={() => removeReviewer(index)}>
                                <X aria-hidden="true" />
                              </Button>
                            )}
                          </div>
                        );
                      })}
                      {canAddReviewer && (
                        <Button type="button" variant="ghost" className="justify-self-start" onClick={addReviewer}>
                          <Plus aria-hidden="true" />
                          검토자 추가
                        </Button>
                      )}
                    </div>
                    <label>
                      검토 요청 메모 <span>(선택)</span>
                      <Textarea
                        className={noteClass}
                        aria-label="검토 요청 메모"
                        value={requestNote}
                        onChange={(event) => updateInputs({ requestNote: event.target.value })}
                        maxLength={2000}
                        rows={3}
                        placeholder="검토할 내용이나 확인할 점"
                      />
                    </label>
                    <div className="document-publication-actions">
                      <Button
                        type="button"
                        className={actionButtonClass}
                        disabled={!reviewerSelectionValid}
                        onClick={() => void transition('request')}
                      >
                        <Send aria-hidden="true" />
                        검토 요청 보내기
                      </Button>
                    </div>
                  </fieldset>
                </section>
              )}
            </>
          )}

          {snapshotLoading && (
            <p role="status">{snapshotLoading === 'review' ? '검토본' : '발행본'}을 불러오는 중…</p>
          )}
          {snapshotError && (
            <p className="document-publication-error" role="alert">
              {snapshotError}
            </p>
          )}
          {selectedSnapshot && renderedContent && (
            <section
              className="document-publication-snapshot"
              aria-label={snapshotKind === 'review' ? '검토 고정본 내용' : '발행 고정본 내용'}
            >
              <header>
                <span>
                  {previousSnapshot ? '이전 ' : ''}
                  {snapshotKind === 'review' ? '검토 요청 당시 저장본' : '발행 당시 저장본'} · 읽기 전용
                </span>
                <h3>{selectedSnapshot.title}</h3>
                <time>
                  {timestamp(selectedSnapshot.createdAt)} · {person(selectedSnapshot.authorId)}
                </time>
              </header>
              <p className="document-publication-help">
                참조 이름은 저장된 값을 표시합니다. 포함 대상의 현재 본문은 표시하지 않습니다.
              </p>
              <DocumentBlocksProvider
                data={frozenData}
                documentId={page.id}
                content={renderedContent}
                openIssue={noNavigation}
                openDocument={noNavigation}
              >
                <ReadonlyDocumentContent
                  key={`${snapshotKind}:${selectedSnapshot.id}`}
                  content={renderedContent}
                  documentId={page.id}
                  pinnedSource={{ documentId: page.id, revisionId: selectedSnapshot.id }}
                  nodeBudget={30000}
                  showOutline
                  sectionId={initialSnapshot && initialSnapshot.kind === snapshotKind && initialSnapshot.revisionId === selectedSnapshot.id ? sectionId : null}
                  sectionLinkHref={snapshotKind && canLinkSection ? id => documentSectionHash(page.id, id, page.projectId ?? projectId,
                    { kind: snapshotKind, revisionId: selectedSnapshot.id }) : undefined}
                />
              </DocumentBlocksProvider>
            </section>
          )}
        </div>
        <footer className="document-publication-footer">
          <span>
            {busy ? '검토 상태를 저장하는 중…' : '검토·발행은 저장된 문서 버전을 기준으로 진행합니다.'}
          </span>
          <Button type="button" variant="outline" className="max-[600px]:ml-auto" onClick={close}>
            닫기
          </Button>
        </footer>
      </section>
    </div>,
    window.document.body,
  );
}
