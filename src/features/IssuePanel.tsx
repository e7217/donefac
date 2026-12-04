'use client';

import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { ArrowRight, CalendarRange, Check, ChevronLeft, ChevronRight, Copy, Ellipsis, Eye, FileText, Flag, FolderInput, GitMerge, Link2, ListTree, MessageSquare, PanelRightClose, PanelRightOpen, Pencil, Plus, RotateCcw, SquareChartGantt, Trash2, Undo2, X } from 'lucide-react';
import { type AttachmentHead, type AutomationRun, type Comment, type CustomFieldValue, type Dependency, type DocPage, type FeatureProps, type GitlabStatusSuggestion, type Issue, type IssueCommentView, type IssueDescriptionFormat, type IssueRelation, type LinkedDocumentCreationResult, type ResourceLink, type ScheduleBulkDateChanges, type SchedulePasteApplyResult, type SchedulePreview, type ScheduleUndoScope, type WorkspaceSnapshot } from '../../shared/types';
import { api, ApiError, patch, post, relativeTime, remove } from '../lib/api';
import { allowedNextStatuses, projectWorkflow, statusMeta } from '../../shared/workflow-helpers';
import { IssueTypeIcon } from './Issues';
import { issueTypeMeta } from '../../shared/issue-schema';
import { findIssueDocumentReferences } from '../../shared/document-references';
import { commentWebLinkRanges } from '../../shared/comment-web-links';
import { issueSearchAliasLabel, issueSearchAliases } from '../../shared/workspace-search';
import type { IssueRelationScheduleMode } from '../../shared/issue-relations';
import { NewIssueModal, type ScheduleIssueLink } from './NewIssueModal';
import { SourceOrigins } from './SourceOrigins';
import { JiraDeadlineRecovery } from './JiraDeadlineRecovery';
import { JiraOriginalCommentLinks } from './JiraOriginalCommentLinks';
import { IssueRelations, type IssueRelationsHandle } from './IssueRelations';
import { Attachments, type AttachmentsHandle } from './Attachments';
import { COMMENT_LIST_CHANGED, CommentTrashButton } from './CommentTrashButton';
import { CommentMentionInput, commentDraftPayload, emptyCommentDraft, type CommentDraft } from './CommentMentions';
import { issueCommentDraftKey, readIssueCommentDraft, writeIssueCommentDraft } from './issue-comment-draft';
import { CommentEditBody, CommentEditButton, CommentEditedMark, useCommentEditing } from './CommentEdit';
import { IssueWorklogs } from './IssueWorklogs';
import { TimeReservations } from './TimeReservations';
import { IssueGitlabActivity } from './IssueGitlabActivity';
import { gitlabCommentReferenceKey } from './GitlabActivity';
import { issueBodyDraftKey, readIssueBodyDraft, settleIssueBodyDraft, writeIssueBodyDraft } from './issue-body-draft';
import { IssueScheduleSaveReview } from './IssueScheduleSaveReview';
import { IssueAutomationHistory } from './IssueAutomationHistory';
import { IssueChangeHistory } from './IssueChangeHistory';
import { IssueJiraStatusHistory } from './IssueJiraStatusHistory';
import { IssueDocumentPreview } from './IssueDocumentPreview';
import { IssueLinkedDocumentCreate } from './IssueLinkedDocumentCreate';
import { IssueProjectMove } from './IssueProjectMove';
import { ResourceLinkPicker } from './ResourceLinkPicker';
import { NotificationSubscriptionButton } from './NotificationSubscriptionButton';
import { FavoriteAction } from './FavoritesState';
import { AtlassianLinks } from './AtlassianLinks';
import type { GitlabIssueReviewSelection, IssueReviewDirection, IssueReviewPosition } from '../lib/issue-review';
import { afterAcceptedNavigation } from '../lib/navigation';
import { newRequestId } from '../lib/request-id';
import { useScheduleUndo } from './schedule-undo';
import { dependencyLabel, errorMessage } from './schedule-utils';
import { GanttDependencyModal, type DependencyInput, type RelatedIssueDirection } from './GanttDependencyModal';
import { GanttRowScheduleEdit } from './GanttRowScheduleEdit';
import type { GanttIssueDateDrafts, StoredGanttDateDraft } from './gantt-date-draft-storage';
import { GanttCascadeDialog, type TeamFollowUpSelection } from './GanttCascadeDialog';
import { GanttTeamFollowUpChooser, type TeamFollowUpChoice } from './GanttTeamFollowUpChooser';
import { groupActiveTeamBlockers } from './team-follow-up-choices';
import type { ScheduleApplyResult } from './AutomaticScheduleDialog';
import { createIssueSaveQueue, IssueSaveConflictError, type IssueFieldChange, type IssueFieldGroup, type IssueSaveQueue } from './issue-autosave';
import { IssuePropertiesPanel, IssueSummaryChips, statusChangeRequirements, type IssueStatusRequest } from './IssuePropertiesPanel';
import { readPropertiesCollapsed, writePropertiesCollapsed } from './issue-properties-preference';
import { clampIssuePanelWidth, dragIssuePanelWidth, dragIssuePropertiesWidth, issuePanelMaxWidth, ISSUE_PANEL_MIN_WIDTH,
  ISSUE_PROPERTIES_DEFAULT_WIDTH, ISSUE_PROPERTIES_MAX_WIDTH, ISSUE_PROPERTIES_MIN_WIDTH, keyboardLayoutWidth, readIssuePanelLayout,
  writeIssuePanelLayout, type IssuePanelLayout } from './issue-panel-layout-preference';
import { ResizeHandle } from '../components/ui/resize-handle';
import { IssueActionBar, type IssueAction } from './IssueActionBar';
import { IssueActivityTabs, type IssueActivityTab } from './IssueActivityTabs';
import { Button } from '@/src/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/src/components/ui/dropdown-menu';
import { Input } from '@/src/components/ui/input';
import { cn } from '@/src/lib/utils';
import { issueFormError, issueFormLabel, issueHeadingCount, issueRelatedHeading, issueRelatedSection, issueSectionEmpty, issueWarningBox } from './issue-form-classes';
import { LAYER_1_HEX, readableFill, readableTint } from '../../shared/readable-color';
import './issues.css';
import './issue-decision-source.css';
import './issue-schedule-relations.css';

const sectionHeading = cn(issueRelatedHeading, 'm-0');
const sectionHeader = 'mb-3 flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2';
const sectionActions = 'flex flex-wrap items-center gap-2';

const DocumentDecisionRevision = lazy(() => import('./DocumentBlocks').then(module => ({ default: module.DocumentDecisionRevision })));
// TipTap/ProseMirror stay out of the workspace bundle; the body editor loads when an issue opens.
const IssueBodyEditor = lazy(() => import('./IssueBodyEditor').then(module => ({ default: module.IssueBodyEditor })));
/**
 * Stands in for the body while the editor code loads. It takes no input, so nothing typed can be lost and no
 * placeholder is saved; the title, the restored draft and autosave live in the panel and keep working.
 */
function IssueBodyLoading() {
  return <div role="status" className="flex min-h-32 flex-col gap-2 rounded-md border border-border-subtle bg-surface-1 p-3" aria-busy="true" aria-label="본문 편집기를 불러오는 중">
    <span className="h-3 w-2/3 animate-pulse rounded-sm bg-layer-1" />
    <span className="h-3 w-1/2 animate-pulse rounded-sm bg-layer-1" />
    <span className="h-3 w-3/5 animate-pulse rounded-sm bg-layer-1" />
  </div>;
}
const ISSUE_COMMENT_LENGTH_LIMIT = 10_000;
type RelationScheduleReview = { relation: IssueRelation; mode: IssueRelationScheduleMode; reload: () => Promise<void> };
type IssueDependencyEditor =
  | { otherRole: RelatedIssueDirection; dependency?: Dependency; review?: never }
  | { otherRole?: never; dependency?: never; review: RelationScheduleReview };
/** `name` names a save in progress ("작업 시간"); `label` names unsaved input ("작업 시간 기록"). */
type ChildDraft = { dirty: boolean; pending: boolean; discard: () => void; name: string; label: string };
type ChildDrafts = Record<'relation' | 'worklog' | 'reservation' | 'gitlab', ChildDraft | null>;
type RelatedSection = IssueAction | 'gitlab';
const draftList = (drafts: ChildDrafts) => Object.values(drafts).filter((value): value is ChildDraft => value !== null);
const childDraftPending = (drafts: ChildDrafts) => draftList(drafts).some(value => value.pending);
/** Names the saves still running in sections or tabs that may be hidden, e.g. "작업 시간·업무 관계". */
const pendingDraftNames = (drafts: ChildDrafts) => draftList(drafts).filter(value => value.pending).map(value => value.name).join('·');
/** Names unsaved input in sections or tabs that may be hidden, e.g. "작업 시간 기록". */
const dirtyDraftLabels = (drafts: ChildDrafts) => draftList(drafts).filter(value => value.dirty).map(value => value.label).join('·');
type IssueEditError = { message: string; openBlockers?: boolean };
type IssueScheduleSaveInput = {
  expectedVersion: number;
  startDate: string | null;
  endDate: string | null;
  dueDate: string | null;
  status?: Issue['status'];
};
const SCHEDULE_DATE_FIELDS = ['startDate', 'endDate', 'dueDate'] as const;
/** Any change that moves a date, including dates entered with a status change, needs the schedule review. */
function needsScheduleReview(change: IssueFieldChange) {
  return !Object.hasOwn(change.patch, 'schedulePreviewId') &&
    (change.group === 'dates' || SCHEDULE_DATE_FIELDS.some(field => Object.hasOwn(change.patch, field)));
}
type ScheduleSaveReview = { preview: SchedulePreview; input: IssueScheduleSaveInput; change: IssueFieldChange; staleMessage?: string };
type PropertyFailure = { message: string; change: IssueFieldChange; uncertain: boolean; openBlockers?: boolean };
type TicketTeamFollowUp = Omit<TeamFollowUpSelection, 'source'> & {
  source: Issue;
  choosing: boolean;
  ganttDateDraft?: StoredGanttDateDraft;
};
type IssuePanelProps = FeatureProps & {
  issueId: string;
  documentOverlay?: boolean;
  modalFocus?: boolean;
  previewDocumentId: string | null;
  commentFocus?: { commentId: string; activation: number };
  reviewPosition?: IssueReviewPosition;
  gitlabActivitySelection?: GitlabIssueReviewSelection;
  gitlabActivityId?: string | null;
  onCopyGitlabActivityLink: (linkId: string) => void;
  ganttDateDraftsRef?: RefObject<GanttIssueDateDrafts | null>;
  onAdvanceReview?: (direction: IssueReviewDirection) => void;
  onClose: () => void;
  onOpenIssueSchedule: (id: string) => boolean;
  onOpenMilestone: (id: string) => boolean;
  onPreviewDocument: (id: string) => boolean;
  onCloseDocumentPreview: () => boolean;
};

function textChanged(left: Issue, right: Issue) {
  const changed = changedText(left, right);
  return changed.title || changed.body;
}

const formatOf = (issue: Pick<Issue, 'descriptionFormat'>): IssueDescriptionFormat => issue.descriptionFormat ?? 'plain';
function changedText(current: Issue, base: Issue) {
  return { title: current.title.trim() !== base.title.trim(),
    body: current.description !== base.description || formatOf(current) !== formatOf(base) };
}

/** Title and body edits save on their own once typing pauses this long. */
const TEXT_AUTOSAVE_DELAY_MS = 1_000;
type TextGroup = 'title' | 'body';
type SentText = { title?: string; body?: { description: string; descriptionFormat: IssueDescriptionFormat } };
type TextFailure = { message: string; uncertain: boolean };
type TextSaveState = { saving: boolean; failure: TextFailure | null; savedAt: string | null };
/** Which of my title and body met someone else's change; only those wait for the person's choice. */
type TextConflict = { title: boolean; body: boolean };
const NO_TEXT_CONFLICT: TextConflict = { title: false, body: false };
const hasTextConflict = (value: TextConflict) => value.title || value.body;

/** Opens a title and body that this browser kept but the server does not have yet. */
function restoreIssueText(issue: Issue | undefined, key: string): {
  draft: Issue | undefined; restored: boolean; stale: boolean; conflict: TextConflict; baseVersion?: number;
} {
  const storage = browserStorage();
  if (!issue || !storage) return { draft: issue, restored: false, stale: false, conflict: NO_TEXT_CONFLICT };
  settleIssueBodyDraft(storage, key, issue);
  const stored = readIssueBodyDraft(storage, key);
  if (!stored) return { draft: issue, restored: false, stale: false, conflict: NO_TEXT_CONFLICT };
  // Older drafts did not say which fields were edited; keeping both never loses the person's text.
  const edited = stored.edited ?? { title: true, body: true };
  return {
    // Fields the person did not edit follow the server, so a colleague's newer text is not restored over.
    draft: { ...issue, ...(edited.title ? { title: stored.title } : {}),
      ...(edited.body ? { description: stored.description, descriptionFormat: stored.descriptionFormat } : {}) },
    restored: true,
    // A newer server copy may hold someone else's text; let the person choose instead of saving over it.
    stale: stored.baseVersion !== issue.version,
    conflict: stored.baseVersion !== issue.version ? edited : NO_TEXT_CONFLICT,
    baseVersion: stored.baseVersion,
  };
}

/** Shows a property change before the server confirms it. */
function applyPropertyChange(base: Issue, change: IssueFieldChange): Issue {
  const fields = { ...change.patch };
  delete fields.schedulePreviewId;
  delete fields.gitlabStatusSuggestionToken;
  const next = { ...base, ...fields } as Issue;
  if (change.group.startsWith('custom:')) {
    const key = change.group.slice('custom:'.length);
    const values = fields.customFields as Issue['customFields'];
    next.customFields = { ...(base.customFields ?? {}), [key]: values?.[key] ?? null };
  }
  return next;
}

function withoutPreview(patch: Record<string, unknown>) {
  const next = { ...patch };
  delete next.schedulePreviewId;
  return next;
}

function browserStorage() {
  try { return window.localStorage; } catch { return undefined; }
}

/** Wide enough for the body and the properties column side by side. */
const PROPERTIES_COLUMN_MIN_WIDTH = 900;

function isOpenBlockerError(cause: unknown) {
  return cause instanceof ApiError && cause.status === 422 && cause.details !== null &&
    typeof cause.details === 'object' && 'reason' in cause.details && cause.details.reason === 'open_issue_blockers';
}

function isStaleGitlabStatusSuggestion(cause: unknown): cause is ApiError {
  return cause instanceof ApiError && cause.status === 409 && cause.details !== null &&
    typeof cause.details === 'object' && 'reason' in cause.details && cause.details.reason === 'gitlab_status_suggestion_stale';
}

function isStaleScheduleSaveReview(cause: unknown): cause is ApiError {
  return cause instanceof ApiError && cause.status === 409 && cause.details !== null &&
    typeof cause.details === 'object' && 'reason' in cause.details && cause.details.reason === 'schedule_preview_stale';
}

export function IssuePanel(props: IssuePanelProps) {
  const panel = <IssuePanelContent key={JSON.stringify([props.issueId, props.actorId, props.data.restoreGeneration])} {...props} />;
  return props.documentOverlay ? <div className="issue-panel-document-layer">{panel}</div> : panel;
}

function IssuePanelContent(props: IssuePanelProps) {
  const { data, issueId, documentOverlay, modalFocus, previewDocumentId, commentFocus, onClose, onOpenIssueSchedule, onOpenMilestone, onPreviewDocument, onCloseDocumentPreview,
    reviewPosition, gitlabActivitySelection, gitlabActivityId, onCopyGitlabActivityLink, onAdvanceReview, refresh, notify, openIssue, openDocument } = props;
  const manageFocus = Boolean(documentOverlay || modalFocus);
  const gitlabActivityFocusRef = useRef<string | null>(null);
  const issue = data.issues.find(i => i.id === issueId);
  const linkedMilestones = useMemo(() => (data.milestones ?? [])
    .filter(item => item.projectId === issue?.projectId && item.issueIds.includes(issueId))
    .sort((left, right) => left.date.localeCompare(right.date) || left.title.localeCompare(right.title, 'ko')),
  [data.milestones, issue?.projectId, issueId]);
  const previewDocument = previewDocumentId ? data.documents.find(doc => doc.id === previewDocumentId) : undefined;
  const bodyReferences = useMemo(() => new Map(findIssueDocumentReferences(data.documents, issueId)
    .map(reference => [reference.document.id, reference])), [data.documents, issueId]);
  const { linkedDocuments, linkedDocumentIds, availableDocuments } = useMemo(() => {
    const linkedDocuments = data.resourceLinks.filter(link => link.issueId === issueId);
    const linkedDocumentIds = new Set(linkedDocuments.map(link => link.documentId));
    const documentsById = new Map(data.documents.map(doc => [doc.id, doc]));
    const availableDocuments = data.documents.filter(doc => !linkedDocumentIds.has(doc.id)).map(doc => {
      const ancestors: string[] = [];
      const visited = new Set([doc.id]);
      let parentId = doc.parentId;
      while (parentId && !visited.has(parentId)) {
        const parent = documentsById.get(parentId);
        if (!parent) break;
        visited.add(parentId);
        ancestors.push(parent.title || '제목 없는 문서');
        parentId = parent.parentId;
      }
      return { id: doc.id, title: doc.title || '제목 없는 문서', projectId: doc.projectId, context: ancestors.reverse().join(' / ') };
    });
    return { linkedDocuments, linkedDocumentIds, availableDocuments };
  }, [data.documents, data.resourceLinks, issueId]);
  const bodyDraftKey = issueBodyDraftKey(props.actorId, issueId, data.restoreGeneration);
  const [openedText] = useState(() => restoreIssueText(issue, bodyDraftKey));
  // `draft` holds the title and body being edited; `baseDraft` is the server copy those edits start from.
  const [draft, setDraft] = useState<Issue | undefined>(openedText.draft);
  const [baseDraft, setBaseDraft] = useState<Issue | undefined>(issue);
  const draftRef = useRef(openedText.draft);
  const baseRef = useRef(issue);
  const [conflict, setConflict] = useState<TextConflict>(openedText.conflict);
  const conflictRef = useRef<TextConflict>(openedText.conflict);
  /** Version my conflicting text started from; the browser draft keeps it so reopening still asks before saving. */
  const conflictBaseVersion = useRef<number | null>(hasTextConflict(openedText.conflict) ? openedText.baseVersion ?? null : null);
  const [restoredNotice, setRestoredNotice] = useState(openedText.restored);
  const [textSave, setTextSave] = useState<TextSaveState>({ saving: false, failure: null, savedAt: null });
  const textFailureRef = useRef<TextFailure | null>(null);
  /** Values queued for the server and not yet confirmed, per text group. */
  const sentText = useRef<SentText>({});
  const textTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [bodyUploading, setBodyUploading] = useState(false);
  const bodyUploadingRef = useRef(false);
  /** Remounts the body editor when the server body changes under an unedited draft. */
  const [bodyEditorRevision, setBodyEditorRevision] = useState(0);
  const textAutosave = useRef<{ flush(): void; leaveNotice(): string | null; unsaved(): boolean } | null>(null);
  const [rejectedGitlabStatusToken, setRejectedGitlabStatusToken] = useState<string | null>(null);
  // Latest server copy known to this panel: a save response can be newer than the workspace snapshot.
  const [savedIssue, setSavedIssue] = useState<Issue | null>(null);
  const serverIssue = issue && savedIssue && savedIssue.version > issue.version ? savedIssue : issue;
  const serverIssueRef = useRef(serverIssue);
  useLayoutEffect(() => { serverIssueRef.current = serverIssue; });
  const [overlays, setOverlays] = useState<ReadonlyMap<IssueFieldGroup, IssueFieldChange>>(() => new Map());
  const [savingCounts, setSavingCounts] = useState<ReadonlyMap<IssueFieldGroup, number>>(() => new Map());
  const [failures, setFailures] = useState<ReadonlyMap<IssueFieldGroup, PropertyFailure>>(() => new Map());
  const overlayTokens = useRef(new Map<IssueFieldGroup, number>());
  const changeSequence = useRef(0);
  const saveQueue = useRef<IssueSaveQueue | null>(null);
  const propertyState = useRef({ saving: false, failed: false, uncertain: false });
  const [statusRequest, setStatusRequest] = useState<IssueStatusRequest | null>(null);
  const rejectedStep = useRef<{ status: string; patch: Record<string, unknown> } | null>(null);
  const [collapsedPreference, setCollapsedPreference] = useState(() => readPropertiesCollapsed(browserStorage()));
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && Math.min(1200, window.innerWidth) < PROPERTIES_COLUMN_MIN_WIDTH);
  const [compactExpanded, setCompactExpanded] = useState(false);
  const [layout, setLayout] = useState<IssuePanelLayout>(() => readIssuePanelLayout(browserStorage()));
  const [panelMeasuredWidth, setPanelMeasuredWidth] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(() => typeof window === 'undefined' ? 1440 : window.innerWidth);
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const updateLayout = useCallback((change: Partial<IssuePanelLayout>, persist: boolean) => {
    setLayout(previous => {
      const next = { ...previous, ...change };
      if (persist) writeIssuePanelLayout(browserStorage(), next);
      return next;
    });
  }, []);
  const panelMaxWidth = issuePanelMaxWidth(viewportWidth);
  const panelWidth = layout.panelWidth === null ? panelMeasuredWidth : clampIssuePanelWidth(layout.panelWidth, viewportWidth);
  const propertiesWidth = layout.propertiesWidth ?? ISSUE_PROPERTIES_DEFAULT_WIDTH;
  const propertiesVisible = compact ? compactExpanded : !collapsedPreference;
  useEffect(() => () => { clearTimeout(textTimer.current); saveQueue.current?.dispose(); }, []);
  useLayoutEffect(() => {
    const failed = [...failures.values()];
    // A text save whose result is unknown holds the queue: property saves behind it wait rather than run.
    const textUncertain = Boolean(textFailureRef.current?.uncertain);
    propertyState.current = { saving: savingCounts.size > 0, failed: failed.length > 0, uncertain: failed.some(value => value.uncertain) || textUncertain };
  });
  const [comments, setComments] = useState<IssueCommentView[]>([]);
  const commentEditing = useCommentEditing({
    actorId: props.actorId, resourceId: issueId, refresh, notify,
    onSaved: saved => setComments(previous => previous.map(item => item.id === saved.id
      ? { ...saved, ...(item.jiraOriginalLinksAvailable ? { jiraOriginalLinksAvailable: item.jiraOriginalLinksAvailable } : {}) } : item)),
  });
  const { discard: discardCommentEdit, hasDraft: hasCommentEditDraft, isPending: isCommentEditPending } = commentEditing;
  const commentDraftKey = issueCommentDraftKey(props.actorId, issueId, data.restoreGeneration);
  const [commentComposer, setCommentComposer] = useState(() => readIssueCommentDraft(commentDraftKey));
  const { draft: commentDraft, requestId: commentRequestId, stored: commentStored } = commentComposer;
  const commentField = useRef<HTMLTextAreaElement>(null);
  const unstoredComment = useRef(Boolean(commentDraft.body.trim()) && !commentStored);
  const storeCommentDraft = useCallback((draft: CommentDraft, requestId: string | null = null) => {
    const stored = writeIssueCommentDraft(commentDraftKey, draft, requestId);
    unstoredComment.current = Boolean(draft.body.trim()) && !stored;
    setCommentComposer({ draft, requestId, stored });
  }, [commentDraftKey]);
  const [loadingComments, setLoadingComments] = useState(true);
  const [loadedCommentActivation, setLoadedCommentActivation] = useState<number>();
  const handledCommentActivation = useRef<number>(undefined);
  const commentsHeading = useRef<HTMLHeadingElement>(null);
  const commentActivation = commentFocus?.activation;
  const [commentError, setCommentError] = useState('');
  const missingFocusedComment = commentFocus && loadedCommentActivation === commentActivation && !loadingComments && !commentError &&
    !comments.some(comment => comment.id === commentFocus.commentId);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [scheduleSaveReview, setScheduleSaveReview] = useState<ScheduleSaveReview | null>(null);
  const [dateReviewBusy, setDateReviewBusy] = useState(false);
  const scheduleSaveReturnFocus = useRef(false);
  // The control in the panel that started the review (a date or status picker), focused again when the review closes.
  const scheduleSaveOpener = useRef<HTMLElement | null>(null);
  const closeScheduleSaveReview = useCallback((restoreFocus = true) => {
    scheduleSaveReturnFocus.current = restoreFocus;
    if (!restoreFocus) scheduleSaveOpener.current = null;
    setScheduleSaveReview(null);
  }, []);
  const [commenting, setCommenting] = useState(false);
  const commentingRef = useRef(false);
  const [error, setError] = useState<IssueEditError | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  // Unsaved worklog, reservation, relation or GitLab input, possibly in a hidden tab, named when the confirmation opens.
  const [deleteDraftLabels, setDeleteDraftLabels] = useState('');
  const deleteCancelButton = useRef<HTMLButtonElement>(null);
  const deleteDialogId = useId();
  useEffect(() => { if (deleteConfirm) deleteCancelButton.current?.focus({ preventScroll: true }); }, [deleteConfirm]);
  // Related sections show when they have content, or once their add flow was started from the action bar.
  const [startedSections, setStartedSections] = useState<ReadonlySet<RelatedSection>>(() => new Set());
  const [relationContent, setRelationContent] = useState(false);
  const [automationContent, setAutomationContent] = useState(false);
  const [attachmentContent, setAttachmentContent] = useState(false);
  const attachmentControls = useRef<AttachmentsHandle>(null);
  const dependencySection = useRef<HTMLElement>(null);
  const documentSection = useRef<HTMLElement>(null);
  const gitlabSection = useRef<HTMLDivElement>(null);
  const [childCreation, setChildCreation] = useState<Pick<Issue, 'id' | 'key' | 'title' | 'projectId' | 'version'> | null>(null);
  const childCreationTrigger = useRef<HTMLButtonElement>(null);
  const closeChildCreation = useCallback(() => {
    setChildCreation(null);
    requestAnimationFrame(() => childCreationTrigger.current?.focus({ preventScroll: true }));
  }, []);
  const [cloneCreation, setCloneCreation] = useState<Issue | null>(null);
  const [createdClone, setCreatedClone] = useState<Pick<Issue, 'id' | 'key'> | null>(null);
  const [relationsRefreshKey, setRelationsRefreshKey] = useState(0);
  const relationControls = useRef<IssueRelationsHandle>(null);
  const cloneCreationTrigger = useRef<HTMLButtonElement>(null);
  const createdCloneLink = useRef<HTMLButtonElement>(null);
  const cloneReturnFocus = useRef<'trigger' | 'receipt' | null>(null);
  const closeCloneCreation = useCallback(() => {
    cloneReturnFocus.current ??= 'trigger';
    setCloneCreation(null);
  }, []);
  const showCreatedClone = useCallback(({ id, key }: Issue) => {
    cloneReturnFocus.current = 'receipt';
    setCreatedClone({ id, key });
  }, []);
  useLayoutEffect(() => {
    if (cloneCreation || !cloneReturnFocus.current) return;
    const target = cloneReturnFocus.current === 'receipt' ? createdCloneLink.current : cloneCreationTrigger.current;
    cloneReturnFocus.current = null;
    (target ?? cloneCreationTrigger.current)?.focus({ preventScroll: true });
  }, [cloneCreation, createdClone]);
  const refreshIssueRelations = useCallback(async () => {
    await refresh();
    setRelationsRefreshKey(key => key + 1);
  }, [refresh]);
  const [scheduleIssueCreation, setScheduleIssueCreation] = useState<{ link: ScheduleIssueLink; opener: HTMLButtonElement } | null>(null);
  const [blockedIssueCreation, setBlockedIssueCreation] = useState<{ issue: Issue; opener: HTMLButtonElement } | null>(null);
  function closeBlockedIssueCreation() {
    const opener = blockedIssueCreation?.opener;
    setBlockedIssueCreation(null);
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body && document.activeElement !== opener) return;
      if (opener?.isConnected && !opener.disabled) opener.focus({ preventScroll: true });
    });
  }
  function closeScheduleIssueCreation() {
    const opener = scheduleIssueCreation?.opener;
    setScheduleIssueCreation(null);
    requestAnimationFrame(() => opener?.focus({ preventScroll: true }));
  }
  function focusCreatedScheduleIssue(linkedIssue: Issue) {
    requestAnimationFrame(() => {
      const button = issuePanel.current?.querySelector<HTMLButtonElement>(`[data-related-schedule-issue="${CSS.escape(linkedIssue.id)}"]`);
      button?.focus();
    });
  }
  const [dependencyEditor, setDependencyEditor] = useState<IssueDependencyEditor | null>(null);
  const [rowScheduleEdit, setRowScheduleEdit] = useState<{
    issue: Issue;
    initialDates: ScheduleBulkDateChanges;
    initialDateDraft?: Pick<Issue, 'version' | 'startDate' | 'endDate' | 'dueDate'>;
    ganttDateDraft?: StoredGanttDateDraft;
  } | null>(null);
  const [teamFollowUp, setTeamFollowUp] = useState<TicketTeamFollowUp | null>(null);
  const teamBlockers = useMemo(() => groupActiveTeamBlockers(data,
    new Map(data.projects.map(project => [project.id, project]))), [data]);
  const teamFollowUpChoices = teamBlockers.outgoing.get(issueId) ?? [];
  const scheduleUndoScope: ScheduleUndoScope | null = issue ? { kind: 'issue', id: issue.id } : null;
  const { undoId: scheduleUndoId, recovering: recoveringScheduleUndo, remember: rememberScheduleUndo, undo: undoSchedule } = useScheduleUndo(
    scheduleUndoScope, props.actorId, data.restoreGeneration,
  );
  const [scheduleWarnings, setScheduleWarnings] = useState<string[]>([]);
  const rowScheduleOpener = useRef<HTMLButtonElement>(null);
  const teamFollowUpOpener = useRef<HTMLButtonElement>(null);
  const rowScheduleUndoButton = useRef<HTMLButtonElement>(null);
  const scheduleReturnFocus = useRef<'edit' | 'undo' | 'team-follow-up' | null>(null);
  const rowScheduleGuard = useRef({ dirty: false, pending: false });
  const teamFollowUpGuard = useRef({ dirty: false, pending: false, outcomeUnknown: false });
  const trackRowScheduleDraft = useCallback((_id: string, dirty: boolean, pending = false) => {
    rowScheduleGuard.current = { dirty, pending };
  }, []);
  const closeRowScheduleEdit = useCallback((restoreFocus = true) => {
    rowScheduleGuard.current = { dirty: false, pending: false };
    scheduleReturnFocus.current = restoreFocus ? 'edit' : null;
    setRowScheduleEdit(null);
  }, []);
  const trackTeamFollowUpBusy = useCallback((pending: boolean) => {
    teamFollowUpGuard.current.pending = pending;
  }, []);
  const trackTeamFollowUpDirty = useCallback((dirty: boolean) => {
    teamFollowUpGuard.current.dirty = dirty;
  }, []);
  const trackTeamFollowUpOutcome = useCallback((outcomeUnknown: boolean) => {
    teamFollowUpGuard.current.outcomeUnknown = outcomeUnknown;
  }, []);
  const closeTeamFollowUp = useCallback((restoreFocus = true) => {
    const outcomeUnknown = teamFollowUpGuard.current.outcomeUnknown;
    teamFollowUpGuard.current = { dirty: false, pending: false, outcomeUnknown: false };
    scheduleReturnFocus.current = restoreFocus ? 'team-follow-up' : null;
    setTeamFollowUp(null);
    if (restoreFocus && outcomeUnknown) void refresh().catch(cause => notify(errorMessage(cause), 'error'));
  }, [refresh, notify]);
  const [projectMove, setProjectMove] = useState<{ draftMessage: string | null } | null>(null);
  const projectMoveTrigger = useRef<HTMLButtonElement>(null);
  const projectMoveGuard = useRef({ dirty: false, pending: false, uncertain: false });
  const trackProjectMoveDraft = useCallback((dirty: boolean, pending: boolean, uncertain = false) => { projectMoveGuard.current = { dirty, pending, uncertain }; }, []);
  const closeProjectMove = useCallback((restoreFocus = true) => {
    trackProjectMoveDraft(false, false);
    setProjectMove(null);
    if (restoreFocus) requestAnimationFrame(() => projectMoveTrigger.current?.focus({ preventScroll: true }));
  }, [trackProjectMoveDraft]);
  const [linkedDocumentCreation, setLinkedDocumentCreation] = useState(false);
  const linkedDocumentOpener = useRef<HTMLButtonElement>(null);
  const linkedDocumentGuard = useRef({ dirty: false, pending: false, uncertain: false });
  const trackLinkedDocumentDraft = useCallback((dirty: boolean, pending: boolean, uncertain: boolean) => {
    linkedDocumentGuard.current = { dirty, pending, uncertain };
  }, []);
  const closeLinkedDocumentCreation = useCallback((restoreFocus = true) => {
    trackLinkedDocumentDraft(false, false, false);
    setLinkedDocumentCreation(false);
    if (restoreFocus) requestAnimationFrame(() => linkedDocumentOpener.current?.focus({ preventScroll: true }));
  }, [trackLinkedDocumentDraft]);
  const nestedModalOpen = Boolean(childCreation || cloneCreation || scheduleIssueCreation || blockedIssueCreation || dependencyEditor || rowScheduleEdit || teamFollowUp || projectMove || linkedDocumentCreation || scheduleSaveReview);
  const [dependencyBusy, setDependencyBusy] = useState(false);
  const [jiraDeadlinePending, setJiraDeadlinePending] = useState(false);
  const jiraDeadlinePendingRef = useRef(false);
  const trackJiraDeadlinePending = useCallback((pending: boolean) => {
    jiraDeadlinePendingRef.current = pending;
    setJiraDeadlinePending(pending);
  }, []);
  // Restore focus after the nested dialog is removed and the ticket becomes interactive.
  useLayoutEffect(() => {
    if (dependencyBusy || nestedModalOpen || previewDocumentId || !scheduleReturnFocus.current) return;
    const returnButton = scheduleReturnFocus.current === 'undo' ? rowScheduleUndoButton.current
      : scheduleReturnFocus.current === 'team-follow-up' ? teamFollowUpOpener.current : null;
    scheduleReturnFocus.current = null;
    const target = returnButton ?? rowScheduleOpener.current;
    if (target && !target.disabled && !target.closest('[inert]')) target.focus({ preventScroll: true });
  }, [dependencyBusy, nestedModalOpen, previewDocumentId]);
  const dependencyBusyRef = useRef(false);
  const dependencyDraftRef = useRef(false);
  const dependencyOpener = useRef<HTMLButtonElement | null>(null);
  const addPredecessorButton = useRef<HTMLButtonElement>(null);
  const trackDependencyDraft = useCallback((_id: string, dirty: boolean) => { dependencyDraftRef.current = dirty; }, []);
  const closeDependencyEditor = useCallback(() => {
    const opener = dependencyOpener.current;
    dependencyOpener.current = null;
    setDependencyEditor(null);
    requestAnimationFrame(() => (opener?.isConnected && !opener.disabled ? opener : addPredecessorButton.current)?.focus({ preventScroll: true }));
  }, []);
  const [tab, setTab] = useState<IssueActivityTab>('comments');
  const [linking, setLinking] = useState(false);
  const [linkNotice, setLinkNotice] = useState<{ message: string; reload?: boolean } | null>(null);
  const linkingRef = useRef(false);
  const dirty = Boolean(draft && baseDraft && textChanged(draft, baseDraft));
  // Relations, worklogs, reservations and GitLab stay mounted together, so each keeps its own draft.
  const childDrafts = useRef<ChildDrafts>({ relation: null, worklog: null, reservation: null, gitlab: null });
  const gitlabLinks = useMemo(() => data.gitlabLinks.filter(link => link.issueId === issueId), [data.gitlabLinks, issueId]);
  const trackRelationDraft = useCallback((dirty: boolean, pending: boolean, discard: () => void) => {
    childDrafts.current.relation = dirty || pending ? { dirty, pending, discard, name: '업무 관계', label: '업무 관계 입력' } : null;
  }, []);
  const trackWorklogDraft = useCallback((dirty: boolean, pending: boolean, discard: () => void) => {
    childDrafts.current.worklog = dirty || pending ? { dirty, pending, discard, name: '작업 시간', label: '작업 시간 기록' } : null;
  }, []);
  const trackReservationDraft = useCallback((dirty: boolean, pending: boolean, discard: () => void) => {
    childDrafts.current.reservation = dirty || pending ? { dirty, pending, discard, name: '시간 배정', label: '시간 배정 입력' } : null;
  }, []);
  const trackGitlabDraft = useCallback((dirty: boolean, pending: boolean, discard: () => void) => {
    childDrafts.current.gitlab = dirty || pending ? { dirty, pending, discard, name: 'GitLab 연결', label: 'GitLab 연결 입력' } : null;
  }, []);
  useEffect(() => {
    // Every activity tab stays mounted, so the comments tab opens without discarding anything.
    const focusCommentTab = (event: Event) => {
      const target = (event as CustomEvent<{ issueId: string }>).detail;
      if (!event.defaultPrevented && target?.issueId === issueId) setTab('comments');
    };
    window.addEventListener('donefac:focus-issue-comment', focusCommentTab);
    return () => window.removeEventListener('donefac:focus-issue-comment', focusCommentTab);
  }, [issueId]);
  function applyText(nextDraft: Issue, nextBase: Issue) {
    draftRef.current = nextDraft; baseRef.current = nextBase;
    setDraft(nextDraft); setBaseDraft(nextBase);
  }
  function setTextConflict(value: TextConflict) {
    if (!hasTextConflict(value)) conflictBaseVersion.current = null;
    else if (conflictBaseVersion.current === null) conflictBaseVersion.current = baseRef.current?.version ?? null;
    conflictRef.current = value;
    setConflict(value);
  }
  function setTextFailure(failure: TextFailure | null) {
    textFailureRef.current = failure;
    setTextSave(state => state.failure === failure ? state : { ...state, failure });
  }
  function updateTextSaving() {
    const saving = sentText.current.title !== undefined || sentText.current.body !== undefined;
    setTextSave(state => state.saving === saving ? state : { ...state, saving });
  }
  /** Keeps the unsaved title and body in this browser before any request, and drops them once the server has them. */
  function persistTextDraft() {
    const storage = browserStorage();
    const current = draftRef.current; const base = baseRef.current;
    if (!storage || !current || !base) return;
    const changed = changedText(current, base);
    writeIssueBodyDraft(storage, bodyDraftKey, {
      title: changed.title ? current.title.trim() : base.title,
      description: changed.body ? current.description : base.description,
      descriptionFormat: changed.body ? formatOf(current) : formatOf(base),
      baseVersion: conflictBaseVersion.current ?? base.version, requestId: null, savedAt: new Date().toISOString(), edited: changed,
    });
    if (!changed.title && !changed.body) settleIssueBodyDraft(storage, bodyDraftKey, base);
  }
  /** Which of my edited title and body someone else changed between `base` and `newer` (my own saves excluded). */
  function foreignTextChanges(base: Issue, newer: Issue) {
    const sent = sentText.current;
    return {
      title: newer.title !== base.title && newer.title !== sent.title,
      body: (newer.description !== base.description || formatOf(newer) !== formatOf(base)) &&
        !(sent.body && newer.description === sent.body.description && formatOf(newer) === sent.body.descriptionFormat),
    };
  }
  /**
   * A newer server copy arrived (own save, property save, refresh). Text the person has not edited follows it;
   * edited text stays. A field someone else changed under my edit waits for the person's choice; the other
   * field keeps following the server and saving.
   */
  function adoptServerText(newer: Issue) {
    const base = baseRef.current; const current = draftRef.current;
    if (!base || !current || newer.version <= base.version) return;
    const held = conflictRef.current;
    const changed = changedText(current, base);
    const keepTitle = changed.title || held.title;
    const keepBody = changed.body || bodyUploadingRef.current || held.body;
    const foreign = foreignTextChanges(base, newer);
    const next = { title: held.title || (foreign.title && keepTitle), body: held.body || (foreign.body && keepBody) };
    if (next.title !== held.title || next.body !== held.body) setTextConflict(next);
    applyText({
      ...newer,
      title: keepTitle ? current.title : newer.title,
      description: keepBody ? current.description : newer.description,
      descriptionFormat: keepBody ? current.descriptionFormat : newer.descriptionFormat,
    }, newer);
    if (foreign.body && !keepBody) setBodyEditorRevision(revision => revision + 1);
    persistTextDraft();
  }
  function scheduleTextSave() {
    clearTimeout(textTimer.current);
    textTimer.current = setTimeout(flushText, TEXT_AUTOSAVE_DELAY_MS);
  }
  function editText(change: Partial<Pick<Issue, 'title' | 'description' | 'descriptionFormat'>>) {
    const current = draftRef.current; const base = baseRef.current;
    if (!current || !base) return;
    applyText({ ...current, ...change }, base);
    persistTextDraft();
    scheduleTextSave();
  }
  /** Sends whatever title or body differs from the server copy, one request per group at a time. */
  function flushText() {
    clearTimeout(textTimer.current);
    textTimer.current = undefined;
    const current = draftRef.current; const base = baseRef.current;
    if (!current || !base) return;
    persistTextDraft();
    const sent = sentText.current;
    const held = conflictRef.current;
    const title = current.title.trim();
    // A field waiting for the person's choice is not saved; the other one still is.
    if (!held.title && sent.title === undefined && title && title !== base.title) sendText('title', { title }, title);
    // An image still uploading would be missing from the Markdown; the end of the upload saves again.
    if (!held.body && sent.body === undefined && !bodyUploadingRef.current && changedText(current, base).body) {
      const body = { description: current.description, descriptionFormat: formatOf(current) };
      sendText('body', body, body);
    }
  }
  function sendText(group: TextGroup, patch: Record<string, unknown>, value: string | NonNullable<SentText['body']>) {
    sentText.current = { ...sentText.current, [group]: value };
    if (!textFailureRef.current?.uncertain) setTextFailure(null);
    updateTextSaving();
    const settle = () => {
      const next = { ...sentText.current };
      delete next[group];
      sentText.current = next;
      updateTextSaving();
    };
    issueSaveQueue().enqueue({ group, patch }).then(() => {
      settle();
      setTextFailure(null);
      setTextSave(state => ({ ...state, savedAt: new Date().toISOString() }));
      void refresh().catch(() => undefined);
      flushText();
    }, async err => {
      settle();
      if (err instanceof IssueSaveConflictError || (err instanceof ApiError && err.status === 409)) {
        setTextConflict({ ...conflictRef.current, [group]: true });
        setTextFailure(null);
        await refresh().catch(() => undefined);
        return;
      }
      setTextFailure({ message: errorMessage(err), uncertain: false });
    });
  }
  function retryText() {
    const failure = textFailureRef.current;
    if (!failure) return;
    setTextFailure(null);
    if (failure.uncertain) void saveQueue.current?.retry();
    else flushText();
  }
  function changeBodyUploading(uploading: boolean) {
    bodyUploadingRef.current = uploading;
    setBodyUploading(uploading);
    if (!uploading) flushText();
  }
  /** The person keeps their text: it is saved over the newest server copy. */
  async function overwriteWithMyText() {
    if (!draftRef.current) return;
    try {
      const latest = await latestIssue();
      rememberSaved(latest);
      const current = draftRef.current; const base = baseRef.current;
      // Only the fields I edited go over the latest copy; a colleague's change to another field stays.
      const edited = base ? changedText(current, base) : { title: true, body: true };
      applyText({ ...latest, ...(edited.title ? { title: current.title } : {}),
        ...(edited.body ? { description: current.description, descriptionFormat: current.descriptionFormat } : {}) }, latest);
      if (!edited.body) setBodyEditorRevision(revision => revision + 1);
      setTextConflict(NO_TEXT_CONFLICT);
      flushText();
    } catch (err) { setTextFailure({ message: errorMessage(err), uncertain: false }); }
  }
  /** The person drops their conflicting text for the newest server copy; an edit that did not conflict stays and saves. */
  async function showLatestText() {
    try {
      const latest = await latestIssue();
      rememberSaved(latest);
      const current = draftRef.current; const base = baseRef.current;
      if (!current || !base) return;
      const held = conflictRef.current;
      const changed = changedText(current, base);
      const keepTitle = !held.title && (changed.title || sentText.current.title !== undefined);
      const keepBody = !held.body && (changed.body || bodyUploadingRef.current || sentText.current.body !== undefined);
      // The kept field may have met another change since; it then waits for a choice in turn.
      const foreign = latest.version > base.version ? foreignTextChanges(base, latest) : NO_TEXT_CONFLICT;
      applyText({ ...latest,
        ...(keepTitle ? { title: current.title } : {}),
        ...(keepBody ? { description: current.description, descriptionFormat: current.descriptionFormat } : {}) }, latest);
      setTextConflict(NO_TEXT_CONFLICT);
      const next = { title: keepTitle && foreign.title, body: keepBody && foreign.body };
      if (hasTextConflict(next)) { conflictBaseVersion.current = base.version; setTextConflict(next); }
      setTextFailure(null);
      if (!keepTitle && !keepBody) setRestoredNotice(false);
      if (!keepBody) setBodyEditorRevision(revision => revision + 1);
      persistTextDraft();
      if (keepTitle || keepBody) scheduleTextSave(); else clearTimeout(textTimer.current);
    } catch (err) { setTextFailure({ message: errorMessage(err), uncertain: false }); }
  }
  /** Saves now and says what would still be unsaved if the panel closed. */
  function textLeaveNotice() {
    flushText();
    if (bodyUploadingRef.current) return '본문에 넣을 이미지를 올리는 중입니다. 지금 이동하면 올리던 이미지는 본문에 들어가지 않습니다.';
    const current = draftRef.current; const base = baseRef.current;
    const unsaved = hasTextConflict(conflictRef.current) || textFailureRef.current || (current && base && textChanged(current, base) &&
      sentText.current.title === undefined && sentText.current.body === undefined);
    if (unsaved) return '저장하지 못한 제목·본문이 있습니다. 이 브라우저에 보관한 내용은 다시 열 때 복원합니다.';
    if (sentText.current.title !== undefined || sentText.current.body !== undefined) {
      return '제목·본문을 저장하는 중입니다. 저장하지 못하면 이 브라우저에 보관한 내용을 다시 열 때 복원합니다.';
    }
    return null;
  }
  async function uploadBodyImage(file: File) {
    const attachment = await api<AttachmentHead>(`/attachments?${new URLSearchParams({
      resourceType: 'issue', resourceId: issueId, filename: file.name || `clipboard-image.${file.type.slice(6)}`,
    })}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Type': file.type, 'X-Actor-Id': props.actorId } });
    return { attachmentId: attachment.id, filename: attachment.filename };
  }
  const [, setStatusClock] = useState(0);
  useEffect(() => {
    // Keeps "마지막 저장 · n분 전" current while the panel stays open.
    if (!textSave.savedAt) return;
    const timer = setInterval(() => setStatusClock(tick => tick + 1), 30_000);
    return () => clearInterval(timer);
  }, [textSave.savedAt]);
  useLayoutEffect(() => {
    textAutosave.current = {
      flush: flushText,
      leaveNotice: textLeaveNotice,
      unsaved: () => Boolean(bodyUploadingRef.current || hasTextConflict(conflictRef.current) || textFailureRef.current ||
        sentText.current.title !== undefined || sentText.current.body !== undefined ||
        (draftRef.current && baseRef.current && textChanged(draftRef.current, baseRef.current))),
    };
  });
  const serverVersion = serverIssue?.version;
  useLayoutEffect(() => {
    if (serverIssueRef.current) adoptServerText(serverIssueRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when a newer server copy appears
  }, [serverVersion]);
  useEffect(() => {
    if (openedText.restored && !openedText.stale) scheduleTextSave();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- saves a restored draft once after opening
  }, []);
  const closePanel = useCallback(() => { onClose(); }, [onClose]);
  const navigateIssue = (id: string) => { if (id !== issueId) openIssue(id); };
  const navigateDocument = (id: string) => { openDocument(id); };
  useEffect(() => {
    const navigate = (event: Event) => {
      if (event.defaultPrevented) return;
      // Leaving saves the title and body at once; what is still unconfirmed is named in the confirmation.
      const textNotice = textAutosave.current?.leaveNotice() ?? null;
      const drafts = draftList(childDrafts.current);
      const documentGuard = linkedDocumentGuard.current;
      const followUpGuard = teamFollowUpGuard.current;
      const properties = propertyState.current;
      if (savingRef.current || (properties.saving && !properties.uncertain) || commentingRef.current || linkingRef.current || isCommentEditPending() ||
          drafts.some(value => value.pending) || dependencyBusyRef.current || rowScheduleGuard.current.pending ||
          followUpGuard.pending || projectMoveGuard.current.pending || documentGuard.pending || jiraDeadlinePendingRef.current) {
        event.preventDefault();
        notify('저장이 끝난 후 이동해주세요.', 'error');
        return;
      }
      const childNames = drafts.flatMap(value => value.dirty ? [value.label] : []);
      if (dependencyDraftRef.current) childNames.push('업무 연결 입력');
      if (rowScheduleGuard.current.dirty) childNames.push('일정과 연결 입력');
      if (followUpGuard.dirty) childNames.push('프로젝트 간 일정 입력');
      if (documentGuard.dirty && !documentGuard.uncertain) childNames.push('연결 문서 입력');
      if (hasCommentEditDraft()) childNames.push('댓글 수정 입력');
      if (properties.failed && !properties.uncertain) childNames.push('저장하지 못한 속성');
      const moveGuard = projectMoveGuard.current;
      const moveDiscard = moveGuard.uncertain ? '이동 결과를 아직 확인하지 못했습니다. 다른 화면으로 이동할까요?' : '작성 중인 프로젝트 이동 설정을 버릴까요?';
      const hasUnsavedFields = unstoredComment.current;
      if (moveGuard.dirty && !hasUnsavedFields && !childNames.length && !textNotice && !window.confirm(moveDiscard)) {
        event.preventDefault();
        return;
      }
      if (moveGuard.dirty && (hasUnsavedFields || childNames.length || textNotice)) childNames.push(moveGuard.uncertain ? '프로젝트 이동 결과 확인' : '프로젝트 이동 설정');
      if (hasUnsavedFields || childNames.length || documentGuard.uncertain || followUpGuard.outcomeUnknown || properties.uncertain || textNotice) {
        const hasUnsavedInput = hasUnsavedFields || childNames.length > 0;
        const unsavedNames = [...(unstoredComment.current ? ['보관하지 못한 댓글'] : []), ...childNames];
        const draftMessage = unsavedNames.length ? `저장하지 않은 ${unsavedNames.join('·')}이 있습니다. 내용을 버리고 이동할까요?` : '이동할까요?';
        const unconfirmedSave = properties.uncertain ? '업무 변경이 이미 저장됐을 수 있습니다.' : documentGuard.uncertain ? '연결 문서가 이미 저장됐을 수 있습니다.'
          : followUpGuard.outcomeUnknown ? '프로젝트 간 일정이 이미 저장됐을 수 있습니다.' : '';
        const message = unconfirmedSave ? `${unconfirmedSave} ${hasUnsavedInput ? draftMessage : '저장 결과 확인을 닫고 이동할까요?'}` : draftMessage;
        // The title and body stay in this browser's draft, so they are restored rather than discarded.
        if (!window.confirm(textNotice ? `${textNotice} ${message}` : message)) event.preventDefault();
        else afterAcceptedNavigation(event, () => {
          for (const value of drafts) value.discard();
          setDependencyEditor(null);
          if (unstoredComment.current) storeCommentDraft(emptyCommentDraft());
          setError(null);
        });
      }
      if (rowScheduleEdit) afterAcceptedNavigation(event, () => closeRowScheduleEdit(false));
      if (teamFollowUp) afterAcceptedNavigation(event, () => closeTeamFollowUp(false));
      if (projectMove) afterAcceptedNavigation(event, () => closeProjectMove(false));
      if (linkedDocumentCreation) afterAcceptedNavigation(event, () => closeLinkedDocumentCreation(false));
      if (scheduleSaveReview) afterAcceptedNavigation(event, () => closeScheduleSaveReview(false));
      afterAcceptedNavigation(event, discardCommentEdit);
    };
    const leave = (event: BeforeUnloadEvent) => {
      const properties = propertyState.current;
      if (!textAutosave.current?.unsaved() && !unstoredComment.current && !savingRef.current && !properties.saving && !properties.failed && !commentingRef.current && !linkingRef.current && !jiraDeadlinePendingRef.current &&
          !isCommentEditPending() && !hasCommentEditDraft() && !draftList(childDrafts.current).length && !dependencyDraftRef.current && !dependencyBusyRef.current &&
          !rowScheduleGuard.current.dirty && !rowScheduleGuard.current.pending && !teamFollowUpGuard.current.dirty && !teamFollowUpGuard.current.pending &&
          !teamFollowUpGuard.current.outcomeUnknown && !projectMoveGuard.current.dirty && !projectMoveGuard.current.pending &&
          !linkedDocumentGuard.current.dirty && !linkedDocumentGuard.current.pending && !linkedDocumentGuard.current.uncertain) return;
      event.preventDefault(); event.returnValue = '';
    };
    window.addEventListener('donefac:navigate', navigate); window.addEventListener('beforeunload', leave);
    return () => { window.removeEventListener('donefac:navigate', navigate); window.removeEventListener('beforeunload', leave); };
  }, [notify, projectMove, rowScheduleEdit, teamFollowUp, linkedDocumentCreation, closeProjectMove, closeRowScheduleEdit, closeTeamFollowUp,
    closeLinkedDocumentCreation, scheduleSaveReview, closeScheduleSaveReview, discardCommentEdit, hasCommentEditDraft, isCommentEditPending, storeCommentDraft]);
  useEffect(() => {
    let activeRequest: AbortController | undefined;
    const loadComments = () => {
      activeRequest?.abort();
      const request = new AbortController();
      activeRequest = request;
      void api<IssueCommentView[]>(`/comments?resourceType=issue&resourceId=${encodeURIComponent(issueId)}`, {
        signal: request.signal, headers: { 'X-Actor-Id': props.actorId },
      }).then(value => { if (!request.signal.aborted) { setComments(value); setCommentError(''); } })
        .catch(err => { if (!request.signal.aborted) setCommentError(errorMessage(err)); })
        .finally(() => {
          if (!request.signal.aborted) {
            setLoadingComments(false);
            setLoadedCommentActivation(commentActivation);
          }
        });
    };
    loadComments();
    window.addEventListener(COMMENT_LIST_CHANGED, loadComments);
    window.addEventListener('donefac:trash-changed', loadComments);
    window.addEventListener('donefac:workspace-imported', loadComments);
    return () => {
      activeRequest?.abort();
      window.removeEventListener(COMMENT_LIST_CHANGED, loadComments);
      window.removeEventListener('donefac:trash-changed', loadComments);
      window.removeEventListener('donefac:workspace-imported', loadComments);
    };
  }, [issueId, props.actorId, commentActivation]);
  const closeButton = useRef<HTMLButtonElement>(null);
  const menuActionChosen = useRef(false);
  useLayoutEffect(() => {
    if (saving || nestedModalOpen || previewDocumentId || !scheduleSaveReturnFocus.current) return;
    scheduleSaveReturnFocus.current = false;
    const opener = scheduleSaveOpener.current;
    scheduleSaveOpener.current = null;
    const target = opener?.isConnected && !opener.closest('[inert]') && !(opener as HTMLButtonElement).disabled ? opener : closeButton.current;
    target?.focus({ preventScroll: true });
  }, [saving, nestedModalOpen, previewDocumentId]);
  const previousReviewButton = useRef<HTMLButtonElement>(null);
  const nextReviewButton = useRef<HTMLButtonElement>(null);
  const reviewFocusDirection = reviewPosition?.focusDirection;
  const issuePanel = useRef<HTMLElement>(null);
  const hasIssue = Boolean(issue);
  useLayoutEffect(() => {
    const element = issuePanel.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => { setCompact(element.clientWidth < PROPERTIES_COLUMN_MIN_WIDTH); setPanelMeasuredWidth(element.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasIssue]);
  const previewOpener = useRef<HTMLButtonElement | null>(null);
  const previousPreview = useRef<string | null>(null);
  useLayoutEffect(() => {
    const closedDocumentId = previousPreview.current;
    previousPreview.current = previewDocumentId;
    if (previewDocumentId || !closedDocumentId) return;
    const opener = previewOpener.current;
    previewOpener.current = null;
    const frame = requestAnimationFrame(() => {
      const trigger = opener?.isConnected && opener.dataset.previewDocumentId === closedDocumentId
        ? opener
        : issuePanel.current?.querySelector<HTMLButtonElement>(`[data-preview-document-id="${CSS.escape(closedDocumentId)}"]`);
      (trigger && !trigger.disabled ? trigger : closeButton.current)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [previewDocumentId]);
  useEffect(() => {
    const reviewButton = reviewFocusDirection === 'previous' ? previousReviewButton.current
      : reviewFocusDirection === 'next' ? nextReviewButton.current : null;
    if (reviewButton && !reviewButton.disabled) reviewButton.focus({ preventScroll: true });
    else if ((manageFocus || reviewFocusDirection) && !gitlabActivityId && !gitlabActivitySelection) closeButton.current?.focus({ preventScroll: true });
  }, [manageFocus, reviewFocusDirection, gitlabActivityId, gitlabActivitySelection]);
  useEffect(() => {
    if (!commentFocus || loadedCommentActivation !== commentFocus.activation || handledCommentActivation.current === commentFocus.activation
      || previewDocumentId || nestedModalOpen) return;
    if (tab !== 'comments') {
      setTab('comments');
      return;
    }
    const target = document.getElementById(`issue-comment-${commentFocus.commentId}`) ?? commentsHeading.current;
    if (!target) return;
    handledCommentActivation.current = commentFocus.activation;
    target.scrollIntoView({ block: 'nearest' });
    target.focus({ preventScroll: true });
  }, [commentFocus, loadedCommentActivation, previewDocumentId, nestedModalOpen, tab]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || nestedModalOpen || previewDocumentId) return;
      if (manageFocus) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (!saving && !dependencyBusyRef.current && !jiraDeadlinePendingRef.current) closePanel();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [closePanel, saving, nestedModalOpen, manageFocus, previewDocumentId]);

  function keepIssuePanelFocus(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key !== 'Tab' || event.defaultPrevented) return;
    const panel = event.currentTarget;
    const focusable = [...panel.querySelectorAll<HTMLElement>(
      'button:not(:disabled), select:not(:disabled), textarea:not(:disabled), input:not(:disabled), a[href], summary, [tabindex="0"], [contenteditable="true"]',
    )].filter(element => element.tabIndex >= 0 && !element.closest('[inert]') && element.getClientRects().length > 0);
    const first = focusable[0];
    const last = focusable.at(-1);
    const active = document.activeElement;
    if (!first || active === panel || (event.shiftKey ? active === first : active === last)) {
      event.preventDefault();
      (event.shiftKey ? last ?? panel : first ?? panel).focus({ preventScroll: true });
    }
  }

  if (!issue || !draft || !serverIssue) return <div className="issue-panel-backdrop"><aside className="issue-detail-panel"><Button variant="ghost" size="icon" onClick={closePanel} aria-label="닫기"><X /></Button><div className="issue-empty">업무를 찾을 수 없습니다.</div></aside></div>;
  const savedRelationIssue = serverIssue;
  const displayIssue = [...overlays.values()].reduce(applyPropertyChange, serverIssue);
  const bodyOnlyReferences = [...bodyReferences.values()].filter(({ document }) => !linkedDocumentIds.has(document.id));
  const activities = data.activities.filter(a => a.resourceId === issueId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const children = data.issues.filter(i => i.parentId === issueId).map(child => ({
    child, status: statusMeta(data, child.projectId, child.status),
  }));
  const completedChildren = children.filter(({ status }) => status.category === 'done').length;
  const nextStatuses = allowedNextStatuses(data, serverIssue);
  const dependencies = data.dependencies.filter(d => d.predecessorId === issueId || d.successorId === issueId);
  const hasOtherIssueInProject = data.issues.some(value => value.projectId === issue.projectId && value.id !== issueId);
  const editingDependency = dependencyEditor?.dependency;
  const relationScheduleReview = dependencyEditor?.review;
  const latestDependency = editingDependency && dependencies.find(value => value.id === editingDependency.id);
  const staleDependencyMessage = editingDependency && (!latestDependency
    ? '이 연결이 더 이상 존재하지 않습니다. 편집을 닫고 현재 목록을 확인하세요.'
    : (latestDependency.version ?? 1) !== (editingDependency.version ?? 1)
      ? '다른 작업자가 이 연결을 변경했습니다. 편집을 닫고 다시 열어 최신 연결을 확인하세요.' : undefined);
  function openRowScheduleEdit() {
    if (!issue || !draft || !baseDraft) return;
    if (savingRef.current || propertyState.current.saving || dependencyBusyRef.current || commenting || isCommentEditPending() ||
      linkingRef.current || childDraftPending(childDrafts.current)) {
      notify('현재 요청이 끝난 뒤 일정과 연결을 편집해 주세요.', 'error');
      return;
    }
    if (baseDraft.projectId !== issue.projectId) {
      notify('업무가 다른 프로젝트로 이동했습니다. 최신 업무를 확인한 뒤 일정을 편집해 주세요.', 'error');
      return;
    }
    const initialDates: ScheduleBulkDateChanges = {};
    const ganttDateDraft = props.ganttDateDraftsRef?.current?.read(savedRelationIssue);
    if (ganttDateDraft) {
      const { version, startDate, endDate, draftStart, draftEnd } = ganttDateDraft;
      if (draftStart !== startDate) initialDates.startDate = draftStart;
      if (draftEnd !== endDate) initialDates.endDate = draftEnd;
      if (Object.keys(initialDates).length) {
        // A newer copy with the same dates (such as this ticket's own title or body autosave) does not make the draft stale.
        const datesUnchanged = startDate === savedRelationIssue.startDate && endDate === savedRelationIssue.endDate &&
          version <= savedRelationIssue.version;
        setRowScheduleEdit({ issue: savedRelationIssue, initialDates, ganttDateDraft,
          initialDateDraft: { version: datesUnchanged ? savedRelationIssue.version : version, startDate, endDate, dueDate: savedRelationIssue.dueDate } });
        return;
      }
    }
    setRowScheduleEdit({ issue: savedRelationIssue, initialDates });
  }
  function openTeamFollowUp() {
    if (!issue || !draft || !baseDraft || !teamFollowUpChoices.length) return;
    if (savingRef.current || propertyState.current.saving || commentingRef.current || linkingRef.current || dependencyBusyRef.current || isCommentEditPending() ||
        childDraftPending(childDrafts.current) || jiraDeadlinePendingRef.current) {
      notify('현재 요청이 끝난 뒤 프로젝트 간 일정을 검토해 주세요.', 'error');
      return;
    }
    if (baseDraft.projectId !== issue.projectId) {
      notify('업무가 다른 프로젝트로 이동했습니다. 최신 업무를 확인한 뒤 일정을 편집해 주세요.', 'error');
      return;
    }
    const ganttDateDraft = props.ganttDateDraftsRef?.current?.read(savedRelationIssue);
    // The original dates let the review retain just the edited endpoint if the other endpoint changed on the server.
    // A newer copy with the same dates (such as this ticket's own title or body save) does not make the draft stale.
    const datesUnchanged = ganttDateDraft && ganttDateDraft.startDate === savedRelationIssue.startDate &&
      ganttDateDraft.endDate === savedRelationIssue.endDate && ganttDateDraft.version <= savedRelationIssue.version;
    const source = ganttDateDraft ? {
      ...savedRelationIssue, version: datesUnchanged ? savedRelationIssue.version : ganttDateDraft.version,
      startDate: ganttDateDraft.startDate, endDate: ganttDateDraft.endDate,
    } : savedRelationIssue;
    const initialDates = ganttDateDraft && { startDate: ganttDateDraft.draftStart, endDate: ganttDateDraft.draftEnd };
    const initialChange = initialDates && { id: source.id, expectedVersion: source.version, ...initialDates };
    setTeamFollowUp({ source, initialChange, ganttDateDraft, choices: teamFollowUpChoices, choosing: teamFollowUpChoices.length > 1 });
  }
  function chooseTeamFollowUps(choices: readonly TeamFollowUpChoice[]) {
    setTeamFollowUp(current => current && { ...current, choices, choosing: false });
  }
  async function reflectScheduleChange(result: Pick<ScheduleApplyResult, 'updated' | 'warnings'>) {
    // Dates are saved immediately, so the refreshed issue is the only copy to show.
    await refresh();
    setScheduleWarnings(result.warnings ?? []);
  }
  async function reflectRowScheduleEdit(result: SchedulePasteApplyResult) {
    rememberScheduleUndo(result.undoId);
    const ganttDateDraft = rowScheduleEdit?.ganttDateDraft;
    const saved = result.updated.find(value => value.id === issueId);
    if (ganttDateDraft && saved) props.ganttDateDraftsRef?.current?.acceptSaved(ganttDateDraft, saved);
    await reflectScheduleChange(result);
    closeRowScheduleEdit();
    const datesChanged = result.updated.length > 0;
    const linksChanged = Boolean(result.dependencyChanges);
    notify(datesChanged && linksChanged ? '업무 일정과 선후행 연결을 변경했습니다.'
      : datesChanged ? '업무 일정을 변경했습니다.' : '선후행 연결을 변경했습니다.');
  }
  async function reflectTeamFollowUp(result: ScheduleApplyResult, reviewedSource?: Pick<Issue, 'version' | 'startDate' | 'endDate'>) {
    rememberScheduleUndo(result.undoId);
    if (teamFollowUp?.ganttDateDraft) {
      const confirmed = result.updated.find(value => value.id === issueId) ??
        (reviewedSource && { ...teamFollowUp.source, ...reviewedSource });
      if (confirmed) props.ganttDateDraftsRef?.current?.acceptSaved(teamFollowUp.ganttDateDraft, confirmed, { replaceDraft: true });
    }
    await reflectScheduleChange(result);
    closeTeamFollowUp();
    notify(`${result.updated.length}개 업무의 일정을 변경했습니다.`);
  }
  async function undoRowScheduleEdit() {
    if (!scheduleUndoId || dependencyBusyRef.current || savingRef.current || propertyState.current.saving || rowScheduleGuard.current.pending) return;
    dependencyBusyRef.current = true;
    setDependencyBusy(true);
    try {
      const result = await undoSchedule();
      if (!result) return;
      try {
        await reflectScheduleChange(result);
        notify('일정과 연결 변경을 되돌렸습니다.');
      } catch (cause) {
        notify(`일정과 연결 변경을 되돌렸습니다. 최신 업무를 불러오지 못했습니다. ${errorMessage(cause)}`, 'error');
      }
      scheduleReturnFocus.current = 'edit';
    } catch (cause) {
      scheduleReturnFocus.current = 'undo';
      notify(errorMessage(cause), 'error');
    } finally {
      dependencyBusyRef.current = false;
      setDependencyBusy(false);
    }
  }
  function projectMoveDraftMessage() {
    const drafts = draftList(childDrafts.current);
    const pendingNames = pendingDraftNames(childDrafts.current);
    if (pendingNames) return `${pendingNames} 저장이 끝난 뒤 프로젝트를 이동해 주세요.`;
    if (savingRef.current || propertyState.current.saving || commenting || isCommentEditPending() || linkingRef.current || dependencyBusyRef.current || drafts.some(value => value.pending)) {
      return '현재 작업을 저장한 뒤 프로젝트를 이동해 주세요.';
    }
    const draftLabels = dirtyDraftLabels(childDrafts.current);
    if (draftLabels) return `이동을 적용하려면 창을 닫고 작성 중인 ${draftLabels}을 먼저 저장하거나 정리해 주세요.`;
    if (dirty || commentDraft.body.trim() || hasCommentEditDraft() || dependencyDraftRef.current || drafts.some(value => value.dirty)) {
      return '이동을 적용하려면 창을 닫고 저장하지 않은 업무 변경사항이나 작성 중인 댓글·연결을 먼저 정리해 주세요.';
    }
    return null;
  }
  function canPrepareStatus(fromStatus: string, toStatus: string) {
    return Boolean(issue && serverIssue && !saving && !dependencyBusy && !commenting &&
      !overlays.has('typeStatus') && !savingCounts.has('typeStatus') &&
      fromStatus === serverIssue.status && toStatus !== serverIssue.status && nextStatuses.some(status => status.id === toStatus));
  }
  function canPrepareAutomationStatus(run: AutomationRun) {
    return Boolean(issue && run.issueId === issue.id && run.projectId === issue.projectId && run.outcome === 'blocked' &&
      canPrepareStatus(run.fromStatus, run.toStatus));
  }
  function prepareStatus(toStatus: Issue['status'], patch?: Record<string, unknown>) {
    if (savingRef.current || dependencyBusyRef.current || childDraftPending(childDrafts.current)) {
      notify('현재 작업을 저장한 뒤 상태를 편집해 주세요.', 'error');
      return false;
    }
    if (!serverIssue) return false;
    // Without required fields the change saves at once; otherwise the visible status picker asks for them first.
    if (!statusChangeRequirements(data, serverIssue, toStatus).length) void saveProperty({ group: 'typeStatus', patch: { status: toStatus, ...patch } });
    else {
      // Values typed into a step the server turned down (a stale GitLab proposal) come back when the same status is staged again.
      const carried = rejectedStep.current?.status === toStatus ? rejectedStep.current.patch : undefined;
      rejectedStep.current = null;
      setStatusRequest({ id: ++changeSequence.current, status: toStatus, patch, carried });
    }
    return true;
  }
  function prepareAutomationStatus(run: AutomationRun) {
    if (canPrepareAutomationStatus(run)) prepareStatus(run.toStatus);
  }
  function isCurrentGitlabStatusSuggestion(suggestion: GitlabStatusSuggestion) {
    if (!issue || suggestion.issueId !== issue.id || suggestion.projectId !== issue.projectId ||
        suggestion.issueVersion !== issue.version || suggestion.fromStatus !== issue.status ||
        suggestion.workflowVersion !== projectWorkflow(data, issue.projectId).version || suggestion.token === rejectedGitlabStatusToken) return false;
    const currentLink = gitlabLinks.find(link => link.id === suggestion.evidence.link.id);
    return JSON.stringify(currentLink) === JSON.stringify(suggestion.evidence.link);
  }
  function canPrepareGitlabStatusSuggestion(suggestion: GitlabStatusSuggestion) {
    return canPrepareStatus(suggestion.fromStatus, suggestion.toStatus);
  }
  function prepareGitlabStatusSuggestion(suggestion: GitlabStatusSuggestion) {
    if (!isCurrentGitlabStatusSuggestion(suggestion)) {
      notify('GitLab에서 상태를 다시 확인해 주세요.', 'error');
      return;
    }
    if (canPrepareGitlabStatusSuggestion(suggestion)) prepareStatus(suggestion.toStatus, { gitlabStatusSuggestionToken: suggestion.token });
  }
  async function sendIssueSave(body: string) {
    const expectedVersion = (JSON.parse(body) as { expectedVersion: number }).expectedVersion;
    const saved = await api<Issue>(`/issues/${encodeURIComponent(issueId)}`, {
      method: 'PATCH', body, headers: { 'X-Actor-Id': props.actorId },
    });
    if (!saved || saved.id !== issueId || typeof saved.title !== 'string' || !Array.isArray(saved.labels) ||
        !Number.isSafeInteger(saved.version) || saved.version <= expectedVersion) throw new Error('업무 저장 응답을 확인할 수 없습니다.');
    return saved;
  }
  async function latestIssue() {
    const snapshot = await api<WorkspaceSnapshot>('/workspace', { cache: 'no-store' });
    const latest = snapshot.issues.find(value => value.id === issueId);
    if (!latest) throw new Error('업무가 삭제되었거나 더 이상 존재하지 않습니다.');
    return latest;
  }
  function rememberSaved(saved: Issue) {
    // A queue made right after this save must start from it, before the next render updates the ref.
    if (!serverIssueRef.current || saved.version > serverIssueRef.current.version) serverIssueRef.current = saved;
    setSavedIssue(previous => !previous || saved.version > previous.version ? saved : previous);
  }
  /** One request at a time per issue. A fresh queue starts from the latest issue this panel has seen. */
  function issueSaveQueue() {
    const current = saveQueue.current;
    if (current && current.pending() > 0) return current;
    current?.dispose();
    const created = createIssueSaveQueue({
      issueId, actorId: props.actorId,
      base: () => serverIssueRef.current!,
      restoreGeneration: () => data.restoreGeneration,
      send: sendIssueSave,
      latest: latestIssue,
      onSaved: saved => { rememberSaved(saved); adoptServerText(saved); },
      onConflict: () => undefined,
      onUncertain: change => {
        if (change.group === 'title' || change.group === 'body') {
          setTextFailure({ message: '저장 결과를 확인하지 못했습니다. 다시 시도하면 같은 요청으로 확인합니다.', uncertain: true });
          return;
        }
        setFailures(previous => new Map(previous).set(change.group, { message: '저장 결과를 확인하지 못했습니다. 다시 시도하면 같은 요청으로 확인합니다.', change, uncertain: true }));
      },
      newRequestId,
    });
    saveQueue.current = created;
    return created;
  }
  function countSaving(group: IssueFieldGroup, delta: number) {
    setSavingCounts(previous => {
      const next = new Map(previous);
      const count = (next.get(group) ?? 0) + delta;
      if (count > 0) next.set(group, count); else next.delete(group);
      return next;
    });
  }
  function dropOverlay(group: IssueFieldGroup) {
    overlayTokens.current.delete(group);
    setOverlays(previous => { const next = new Map(previous); next.delete(group); return next; });
  }
  /**
   * The server replaces customFields wholesale, and the panel shows values whose save failed (a conflict keeps
   * my value on screen while the server holds a colleague's). So the map sent is the server copy, plus the keys
   * this change edits, plus the keys of saves still on their way — never a failed value someone else replaced.
   */
  function withServerCustomFields(change: IssueFieldChange): IssueFieldChange {
    const mine = change.patch.customFields;
    if (!mine || typeof mine !== 'object' || Array.isArray(mine)) return change;
    if (change.group !== 'typeStatus' && !change.group.startsWith('custom:')) return change;
    const server = serverIssueRef.current!;
    const editedValues = (reference: Issue, edit: IssueFieldChange): [string, CustomFieldValue][] => {
      const values = (edit.patch.customFields ?? {}) as Record<string, CustomFieldValue>;
      if (edit.group.startsWith('custom:')) {
        const key = edit.group.slice('custom:'.length);
        return [[key, values[key] ?? null]];
      }
      const before = reference.customFields ?? {};
      return Object.entries(values).filter(([key, value]) => JSON.stringify(value ?? null) !== JSON.stringify(before[key] ?? null));
    };
    const shown = [...overlays.values()].reduce(applyPropertyChange, server);
    const merged: Record<string, CustomFieldValue> = { ...(server.customFields ?? {}) };
    for (const [group, overlay] of overlays) {
      const failure = failures.get(group);
      if (group === change.group || (failure && !failure.uncertain)) continue;
      for (const [key, value] of editedValues(server, overlay)) merged[key] = value;
    }
    for (const [key, value] of editedValues(shown, change)) merged[key] = value;
    return { ...change, patch: { ...change.patch, customFields: merged } };
  }
  async function commitProperty(change: IssueFieldChange) {
    const { group } = change;
    const token = ++changeSequence.current;
    const sent = withServerCustomFields(change);
    overlayTokens.current.set(group, token);
    setOverlays(previous => new Map(previous).set(group, change));
    setFailures(previous => { const next = new Map(previous); next.delete(group); return next; });
    countSaving(group, 1);
    try {
      await issueSaveQueue().enqueue(sent);
      if (overlayTokens.current.get(group) === token) dropOverlay(group);
      void refresh().catch(() => undefined);
    } catch (err) {
      if (overlayTokens.current.get(group) !== token) return;
      const token_ = change.patch.gitlabStatusSuggestionToken;
      if (typeof token_ === 'string' && isStaleGitlabStatusSuggestion(err)) {
        setRejectedGitlabStatusToken(token_);
        const { status: rejectedStatus, ...stepValues } = change.patch;
        delete stepValues.gitlabStatusSuggestionToken;
        if (typeof rejectedStatus === 'string' && Object.keys(stepValues).length) rejectedStep.current = { status: rejectedStatus, patch: stepValues };
        dropOverlay(group);
        notify(err.message, 'error');
        await refresh().catch(() => undefined);
        return;
      }
      const openBlockers = isOpenBlockerError(err);
      const message = err instanceof IssueSaveConflictError
        ? '다른 사람이 먼저 이 속성을 바꿨습니다. 다시 시도하면 내 값으로 저장하고, 되돌리면 최신 값을 봅니다.'
        : isStaleScheduleSaveReview(err) ? '일정 검토 이후 업무가 바뀌었습니다. 다시 시도해 일정을 다시 검토해 주세요.' : errorMessage(err);
      setFailures(previous => new Map(previous).set(group, { message, change, uncertain: false, openBlockers }));
      if (openBlockers) setRelationsRefreshKey(key => key + 1);
      if (openBlockers || err instanceof IssueSaveConflictError || (err instanceof ApiError && err.status === 409)) await refresh().catch(() => undefined);
    } finally { countSaving(group, -1); }
  }
  function datesInput(change: IssueFieldChange): IssueScheduleSaveInput {
    const shown = [...overlays.values()].reduce(applyPropertyChange, serverIssueRef.current!);
    const next = applyPropertyChange(shown, change);
    const status = typeof change.patch.status === 'string' && change.patch.status !== serverIssueRef.current!.status ? { status: change.patch.status } : {};
    return { expectedVersion: serverIssueRef.current!.version, startDate: next.startDate ?? null, endDate: next.endDate ?? null, dueDate: next.dueDate ?? null, ...status };
  }
  /** The panel control a date change came from: the focused control, or the trigger of the picker that holds focus. */
  function reviewFocusOrigin() {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return null;
    const popover = active.closest<HTMLElement>('[data-slot="popover-content"]');
    const origin = popover?.id ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(popover.id)}"]`) : active;
    return origin && issuePanel.current?.contains(origin) ? origin : null;
  }
  /** Date changes go through the same schedule review the old save button used, then save with the reviewed preview id. */
  async function reviewDates(change: IssueFieldChange, reviewAgain = false) {
    const patch = withoutPreview(change.patch);
    const dates: IssueFieldChange = { group: change.group, patch };
    const input = datesInput(dates);
    // Read before the pickers are disabled for the review request, which moves focus away.
    const origin = reviewFocusOrigin();
    setDateReviewBusy(true);
    try {
      const preview = await post<SchedulePreview>(`/issues/${issueId}/schedule-save-preview`, input);
      if (!preview || !Array.isArray(preview.changes) || !Array.isArray(preview.warnings) ||
          !preview.blocking?.length && !preview.previewId) {
        throw new Error('일정 검토 결과를 불러오지 못했습니다. 다시 시도해 주세요.');
      }
      if (reviewAgain || preview.warnings.length || preview.teamBlockerWarnings?.length || preview.blocking?.length) {
        if (origin) scheduleSaveOpener.current = origin;
        setScheduleSaveReview({ preview, input, change: dates });
        return;
      }
      await commitProperty({ group: change.group, patch: { ...patch, schedulePreviewId: preview.previewId } });
    } catch (err) {
      if (scheduleSaveReview) closeScheduleSaveReview();
      // The review was asked for a version someone else has replaced. Load the newer copy, so 되돌리기 shows
      // the latest dates and 다시 시도 reviews my date against it instead of repeating the stale request.
      const stale = err instanceof ApiError && err.status === 409;
      // Keep showing the date I entered while the failure is up; 되돌리기 drops it for the saved dates.
      overlayTokens.current.set(change.group, ++changeSequence.current);
      setOverlays(previous => new Map(previous).set(change.group, dates));
      setFailures(previous => new Map(previous).set(change.group, {
        message: stale ? '다른 사람이 먼저 업무를 바꿨습니다. 다시 시도하면 최신 업무에 내 날짜를 다시 검토하고, 되돌리면 최신 날짜를 봅니다.' : errorMessage(err),
        change: dates, uncertain: false,
      }));
      if (stale) await refresh().catch(() => undefined);
    } finally { setDateReviewBusy(false); }
  }
  /**
   * 날짜 다시 편집 / closing the review saves nothing. A date kept on the row by an earlier failed review
   * (retried into this review) goes too, so the row shows the saved dates rather than an unsaved one.
   */
  function cancelScheduleSaveReview() {
    const group = scheduleSaveReview?.change.group;
    closeScheduleSaveReview();
    if (group && !savingCounts.get(group)) dropOverlay(group);
  }
  function confirmScheduleSaveReview() {
    const review = scheduleSaveReview;
    if (!review) return;
    const { preview, change } = review;
    if (!preview.previewId || preview.blocking?.length || review.staleMessage) {
      setScheduleSaveReview({ ...review, staleMessage: review.staleMessage ?? '현재 날짜로 일정을 다시 검토해 주세요.' });
      return;
    }
    closeScheduleSaveReview();
    void commitProperty({ group: change.group, patch: { ...change.patch, schedulePreviewId: preview.previewId } });
  }
  async function saveProperty(change: IssueFieldChange) {
    if (needsScheduleReview(change)) return reviewDates(change);
    return commitProperty(change);
  }
  function retryProperty(group: IssueFieldGroup) {
    const failure = failures.get(group);
    if (!failure) return;
    setFailures(previous => { const next = new Map(previous); next.delete(group); return next; });
    if (failure.uncertain) { void saveQueue.current?.retry(); return; }
    void saveProperty({ ...failure.change, patch: withoutPreview(failure.change.patch) });
  }
  function discardProperty(group: IssueFieldGroup) {
    if (failures.get(group)?.uncertain) return;
    setFailures(previous => { const next = new Map(previous); next.delete(group); return next; });
    dropOverlay(group);
  }
  function toggleProperties() {
    if (compact) { setCompactExpanded(value => !value); return; }
    setCollapsedPreference(value => { writePropertiesCollapsed(browserStorage(), !value); return !value; });
  }
  function reflectDuplicateClosure(updated: Issue) {
    if (updated.version <= serverIssue!.version) return;
    rememberSaved(updated);
  }
  async function deleteIssue() {
    const pendingNames = pendingDraftNames(childDrafts.current);
    // The tab or section holding this save may be hidden, so say which one to wait for.
    if (pendingNames) { notify(`${pendingNames} 저장이 끝난 뒤 업무를 휴지통으로 옮겨 주세요.`, 'error'); return; }
    if (!issue || savingRef.current || commenting || isCommentEditPending() || dependencyBusyRef.current) return;
    savingRef.current = true; setSaving(true); setError(null);
    try {
      await remove(`/issues/${issueId}?expectedVersion=${serverIssue?.version ?? issue.version}`);
      window.dispatchEvent(new Event('donefac:trash-changed'));
      // The issue is gone; its unsaved title and body go with it instead of blocking the close.
      clearTimeout(textTimer.current);
      if (baseRef.current) draftRef.current = baseRef.current;
      conflictRef.current = NO_TEXT_CONFLICT; textFailureRef.current = null; sentText.current = {};
      try { browserStorage()?.removeItem(bodyDraftKey); } catch { /* nothing kept */ }
      storeCommentDraft(emptyCommentDraft());
      discardCommentEdit();
      try {
        await refresh();
        notify(`${issue.key} 업무를 휴지통으로 옮겼습니다.`);
      } catch {
        notify(`${issue.key} 업무를 휴지통으로 옮겼습니다. 업무 목록을 불러오지 못했습니다.`, 'error');
      }
      savingRef.current = false;
      onClose();
    } catch (err) { setError({ message: errorMessage(err) }); }
    finally { savingRef.current = false; setSaving(false); }
  }
  function appendGitlabActivityToComment(reference: { href: string; body: string }) {
    if (commentingRef.current || commentRequestId) return;
    const canonical = gitlabCommentReferenceKey(reference.href);
    if (!canonical) return;
    // The comment field lives in the comments tab; show it before focusing.
    setTab('comments');
    if (commentWebLinkRanges(commentDraft.body).some(link => gitlabCommentReferenceKey(link.href) === canonical)) {
      notify('이 GitLab 활동 링크가 댓글 초안에 이미 있습니다.');
      requestAnimationFrame(() => commentField.current?.focus());
      return;
    }
    const current = commentDraft.body;
    const separator = !current.trim() || current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
    const body = `${current}${separator}${reference.body}`;
    if (body.length > ISSUE_COMMENT_LENGTH_LIMIT) {
      notify('댓글을 10,000자 이내로 줄인 뒤 GitLab 활동을 추가해 주세요.', 'error');
      requestAnimationFrame(() => commentField.current?.focus());
      return;
    }
    setCommentError('');
    storeCommentDraft({ ...commentDraft, body });
    requestAnimationFrame(() => {
      const field = commentField.current;
      if (field?.value !== body) return;
      field.focus();
      field.setSelectionRange(body.length, body.length);
    });
  }

  async function addComment(event: FormEvent) {
    event.preventDefault();
    const payload = commentDraftPayload(commentDraft);
    if (!payload.body || commentingRef.current) return;
    const generation = data.restoreGeneration;
    const requestId = generation ? commentRequestId ?? newRequestId() : null;
    commentingRef.current = true;
    setCommenting(true); setCommentError('');
    if (requestId) storeCommentDraft(commentDraft, requestId);
    try {
      const value = await api<Comment>('/comments', { method: 'POST', headers: { 'X-Actor-Id': props.actorId },
        body: JSON.stringify({ resourceType: 'issue', resourceId: issueId, ...payload,
          ...(requestId ? { requestId, expectedRestoreGeneration: generation } : {}) }) });
      if (!value?.id || value.resourceType !== 'issue' || value.resourceId !== issueId || value.authorId !== props.actorId) {
        throw new Error('등록한 댓글 응답을 확인할 수 없습니다.');
      }
      setComments(previous => previous.some(item => item.id === value.id) ? previous : [...previous, value]);
      storeCommentDraft(emptyCommentDraft());
      window.dispatchEvent(new Event(COMMENT_LIST_CHANGED));
      await refresh().catch(() => setCommentError('댓글을 등록했습니다. 티켓 목록을 다시 불러와 주세요.'));
    } catch (err) {
      if (err instanceof ApiError && [400, 404, 409, 422].includes(err.status)) {
        storeCommentDraft(commentDraft);
        setCommentError(errorMessage(err));
      } else {
        setCommentError(requestId ? '댓글 등록 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해 주세요.' : errorMessage(err));
      }
    }
    finally { commentingRef.current = false; setCommenting(false); }
  }
  async function linkDocument(documentId: string) {
    if (linkingRef.current) return false;
    linkingRef.current = true;
    setLinking(true);
    setLinkNotice(null);
    let linked = false;
    try {
      await post('/resource-links', { issueId, documentId, kind: 'related' });
      linked = true;
      await refresh();
      notify('문서를 연결했습니다.');
      return true;
    } catch (err) {
      notify(linked ? '문서를 연결했습니다. 연결 목록을 다시 확인해 주세요.' : errorMessage(err), 'error');
      return false;
    } finally {
      linkingRef.current = false;
      setLinking(false);
    }
  }
  function showCreatedLinkedDocument({ document }: LinkedDocumentCreationResult) {
    closeLinkedDocumentCreation(false);
    notify('새 문서를 만들고 이 업무에 연결했습니다.');
    requestAnimationFrame(() => {
      const link = issuePanel.current?.querySelector<HTMLButtonElement>(`[data-linked-document-id="${CSS.escape(document.id)}"]`);
      if (link) link.focus();
      else linkedDocumentOpener.current?.focus({ preventScroll: true });
    });
  }
  function restoreLinkedDocumentFocus(opener: HTMLButtonElement) {
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body && document.activeElement !== opener) return;
      const target = opener.isConnected && !opener.disabled ? opener : linkedDocumentOpener.current;
      if (target && !target.closest('[inert]')) target.focus({ preventScroll: true });
    });
  }
  async function reloadLinkedDocuments(opener: HTMLButtonElement) {
    if (linkingRef.current) return;
    linkingRef.current = true;
    setLinking(true);
    try {
      await refresh();
      setLinkNotice(null);
    } catch {
      setLinkNotice({ message: '최신 문서 연결을 불러오지 못했습니다.', reload: true });
    } finally {
      linkingRef.current = false;
      setLinking(false);
      restoreLinkedDocumentFocus(opener);
    }
  }
  async function unlinkDocument(link: ResourceLink, title: string, opener: HTMLButtonElement) {
    if (linkingRef.current || savingRef.current) return;
    const source = link.documentSource;
    if (source && !window.confirm(`‘${title}’ 문서 연결과 결정 근거를 해제할까요?`)) return;
    const expected = source && new URLSearchParams({ expectedDecisionRevisionId: source.revisionId,
      expectedDecisionFrom: String(source.from), expectedDecisionTo: String(source.to) });
    const path = `/resource-links/${encodeURIComponent(link.id)}${expected ? `?${expected}` : ''}`;
    // Removing the last link keeps the section open, so focus can return to its "새 연결 문서 만들기".
    startSection('document');
    linkingRef.current = true;
    setLinking(true);
    setLinkNotice(null);
    try {
      let failure: string | undefined;
      try { await remove(path); }
      catch (cause) {
        if (cause instanceof ApiError && cause.status === 409) failure = errorMessage(cause);
        else if (cause instanceof ApiError && cause.status === 404) failure = '이미 해제된 문서 연결입니다.';
        else if (cause instanceof ApiError && cause.status < 500 && ![408, 425, 429, 499].includes(cause.status)) {
          setLinkNotice({ message: errorMessage(cause) });
          return;
        } else {
          try {
            const state = await api<WorkspaceSnapshot>('/workspace', { cache: 'no-store' });
            const current = state.resourceLinks.find(candidate => candidate.id === link.id);
            if (current) {
              const actual = current.documentSource;
              const same = actual?.revisionId === source?.revisionId && actual?.from === source?.from && actual?.to === source?.to;
              failure = same ? '문서 연결이 남아 있습니다. 확인한 뒤 다시 해제할 수 있습니다.'
                : '결정 근거가 바뀌었습니다. 최신 연결을 확인해 주세요.';
            }
          } catch {
            setLinkNotice({ message: '문서 연결 해제 결과를 확인하지 못했습니다.', reload: true });
            return;
          }
        }
      }
      try { await refresh(); }
      catch {
        setLinkNotice({ message: failure ?? '문서 연결을 해제했습니다. 최신 목록을 불러오지 못했습니다.', reload: true });
        return;
      }
      if (failure) setLinkNotice({ message: failure });
      else notify('문서 연결을 해제했습니다.');
    } finally {
      linkingRef.current = false;
      setLinking(false);
      restoreLinkedDocumentFocus(opener);
    }
  }
  function openDependencyEditor(opener: HTMLButtonElement | null, otherRole: RelatedIssueDirection, dependency?: Dependency) {
    if (savingRef.current || dependencyBusyRef.current) return;
    dependencyOpener.current = opener;
    setDependencyEditor({ otherRole, dependency });
  }
  function openRelationScheduleReview(opener: HTMLButtonElement, relation: IssueRelation, mode: IssueRelationScheduleMode, reload: () => Promise<void>) {
    const pendingNames = pendingDraftNames(childDrafts.current);
    if (pendingNames) { notify(`${pendingNames} 저장이 끝난 뒤 일정을 검토해 주세요.`, 'error'); return; }
    if (savingRef.current || dependencyBusyRef.current) return;
    dependencyOpener.current = opener;
    setDependencyEditor({ review: { relation, mode, reload } });
  }
  async function changeDependency(change: () => Promise<unknown>, message: string) {
    if (dependencyBusyRef.current || savingRef.current) return false;
    dependencyBusyRef.current = true;
    setDependencyBusy(true);
    try {
      await change();
      try {
        await refresh();
        notify(message);
      } catch (err) {
        notify(`${message} 최신 목록을 불러오지 못했습니다. ${errorMessage(err)}`, 'error');
      }
      return true;
    } catch (err) {
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) await refresh().catch(() => undefined);
      throw err;
    } finally {
      dependencyBusyRef.current = false;
      setDependencyBusy(false);
    }
  }
  async function saveDependency(input: DependencyInput) {
    const changed = await changeDependency(async () => {
      if (relationScheduleReview) {
        const { relation, reload } = relationScheduleReview;
        try {
          await post(`/issues/${encodeURIComponent(issueId)}/relations/${encodeURIComponent(relation.id)}/schedule-dependency`,
            { ...input, expectedVersion: relation.version });
        } catch (err) {
          if (err instanceof ApiError && (err.status === 409 || err.status === 404)) void reload();
          throw err;
        }
        return;
      }
      if (!editingDependency) return post('/dependencies', input);
      const { type, lagDays } = input;
      const reverse = input.predecessorId !== editingDependency.predecessorId;
      return patch(`/dependencies/${encodeURIComponent(editingDependency.id)}`, {
        expectedVersion: editingDependency.version ?? 1, type, lagDays, ...(reverse ? { reverse: true } : {}),
      });
    }, editingDependency ? '업무 연결을 수정했습니다.' : '선행·후행 업무를 연결했습니다.');
    if (changed) closeDependencyEditor();
  }
  async function unlinkDependency(dependency: Dependency, opener: HTMLButtonElement) {
    try {
      await changeDependency(() => remove(`/dependencies/${encodeURIComponent(dependency.id)}?expectedVersion=${dependency.version ?? 1}`),
        '선행·후행 연결을 해제했습니다.');
    } catch (err) { notify(errorMessage(err), 'error'); }
    requestAnimationFrame(() => (opener.isConnected ? opener : addPredecessorButton.current)?.focus({ preventScroll: true }));
  }
  function linkedDocumentRow(doc: DocPage, link?: ResourceLink) {
    const count = bodyReferences.get(doc.id)?.count;
    const space = !link || doc.projectId !== issue?.projectId
      ? data.projects.find(project => project.id === doc.projectId)?.name ?? '팀 공통' : undefined;
    const title = doc.title || '제목 없는 문서';
    return <div className="issue-related-row">
      <FileText size={15} aria-hidden="true" />
      <div className="issue-document-entry">
        <button type="button" onClick={() => navigateDocument(doc.id)} className="issue-document-link"
          data-linked-document-id={link ? doc.id : undefined}>{title}</button>
        {(space || count) && <small className="issue-document-entry-meta">
          {space && <span>{space}</span>}
          {count && <span>본문 참조 {count}곳</span>}
        </small>}
      </div>
      <Button type="button" variant="outline" size="sm" className="flex-none" aria-label={`${title} 미리보기`} data-preview-document-id={doc.id}
        onClick={event => {
          if (onPreviewDocument(doc.id)) previewOpener.current = event.currentTarget;
        }}><Eye size={14} aria-hidden="true" />미리보기</Button>
      {link && <Button type="button" variant="ghost" size="icon-sm" className="shrink-0" disabled={linking || saving}
        onClick={event => void unlinkDocument(link, title, event.currentTarget)}
        aria-label={`${title} 연결 해제`} title="연결 해제"><X size={14} /></Button>}
    </div>;
  }
  const parent = data.issues.find(i => i.id === issue.parentId);
  const previousKeys = issueSearchAliases(data, issue.id);
  const propertySaving = savingCounts.size > 0;
  const reviewBusy = saving || propertySaving || dateReviewBusy || commenting || linking || dependencyBusy || jiraDeadlinePending || Boolean(commentEditing.operation);
  const deadlineRecoveryBlocked = overlays.has('dates')
    ? '저장하지 않은 날짜가 있습니다. 날짜 저장이 끝나거나 되돌린 뒤 복구해 주세요.'
    : reviewBusy && !jiraDeadlinePending ? '현재 업무 저장이 끝난 뒤 복구해 주세요.' : null;
  const statusFailure = failures.get('typeStatus');
  const failedGroups = new Map([...failures].map(([group, failure]) => [group, failure.message]));
  const queueHeld = Boolean(textSave.failure?.uncertain);
  const savingGroups = queueHeld ? new Set<IssueFieldGroup>() : new Set(savingCounts.keys());
  const waitingGroups = queueHeld ? new Set(savingCounts.keys()) : undefined;
  const propertiesDisabled = dependencyBusy || dateReviewBusy;
  const scheduleActions = <>
    <div className="flex flex-wrap gap-2">
      <Button ref={rowScheduleOpener} variant="outline" type="button" aria-haspopup="dialog" disabled={dependencyBusy || commenting}
        onClick={openRowScheduleEdit}><CalendarRange size={15} aria-hidden="true" />일정과 연결 편집</Button>
      {teamFollowUpChoices.length > 0 && <Button ref={teamFollowUpOpener} variant="outline" type="button" aria-haspopup="dialog"
        disabled={reviewBusy} onClick={openTeamFollowUp}><CalendarRange size={15} aria-hidden="true" />프로젝트 간 일정 검토</Button>}
      <Button variant="ghost" type="button" disabled={dependencyBusy || commenting}
        onClick={() => onOpenIssueSchedule(issue.id)}><SquareChartGantt size={15} aria-hidden="true" />간트에서 일정 보기</Button>
      {scheduleUndoId && <Button ref={rowScheduleUndoButton} variant="ghost" type="button" disabled={dependencyBusy || commenting}
        onClick={() => void undoRowScheduleEdit()}><Undo2 size={15} aria-hidden="true" />
        {recoveringScheduleUndo ? '되돌리기 결과 다시 확인' : '일정과 연결 되돌리기'}</Button>}
    </div>
    {scheduleWarnings.length > 0 && <div className={issueWarningBox} role="status">
      <ul className="my-0.5 pl-4 [overflow-wrap:anywhere]">{scheduleWarnings.map((warning, index) => <li key={`${index}:${warning}`}>{warning}</li>)}</ul>
      <Button variant="ghost" size="icon-xs" type="button" onClick={() => setScheduleWarnings([])} aria-label="일정 경고 닫기"><X size={14} aria-hidden="true" /></Button>
    </div>}
  </>;
  const propertiesPanel = <IssuePropertiesPanel issue={displayIssue} data={data} collapsed={!propertiesVisible} compact={compact}
    save={saveProperty} savingGroups={savingGroups} waitingGroups={waitingGroups} failedGroups={failedGroups} onRetry={retryProperty} onDiscard={discardProperty}
    scheduleActions={scheduleActions} disabled={propertiesDisabled}
    statusFailureAction={statusFailure?.openBlockers && <Button variant="outline" className="mt-1.5" type="button"
      onClick={() => relationControls.current?.focusBlockers()}>차단 업무 보기</Button>}
    statusRequest={propertiesVisible ? statusRequest : null} onStatusRequestHandled={() => setStatusRequest(null)} />;
  const canMoveProject = data.projects.some(project => project.id !== issue.projectId);
  const moveDisabled = saving || commenting || dependencyBusy || linking || jiraDeadlinePending;
  const cloneDisabled = saving || dependencyBusy || jiraDeadlinePending;
  const showDependencies = dependencies.length > 0 || startedSections.has('dependency');
  const showChildren = children.length > 0 || startedSections.has('child');
  const showRelations = relationContent || startedSections.has('relation');
  const showDocuments = linkedDocuments.length > 0 || Boolean(linkNotice) || startedSections.has('document');
  const showGitlab = gitlabLinks.length > 0 || Boolean(gitlabActivityId || gitlabActivitySelection) || startedSections.has('gitlab');
  const showAttachments = attachmentContent || startedSections.has('attachment');
  function startSection(section: RelatedSection) {
    setStartedSections(current => current.has(section) ? current : new Set([...current, section]));
  }
  /** Focuses a control in a section once a just-started section has rendered. */
  function focusInSection(section: RefObject<HTMLElement | null>, selector: string) {
    requestAnimationFrame(() => {
      const root = section.current;
      if (!root) return;
      const target = root.querySelector<HTMLElement>(selector) ?? root;
      target.scrollIntoView({ block: 'nearest' });
      target.focus({ preventScroll: true });
    });
  }
  /** Each action opens the add flow its section already has. */
  const startAction = (action: IssueAction) => {
    startSection(action);
    if (action === 'child') {
      if (!savingRef.current) setChildCreation(issue);
    } else if (action === 'relation') relationControls.current?.startAdd();
    else if (action === 'dependency') {
      if (hasOtherIssueInProject && !savingRef.current && !dependencyBusyRef.current) openDependencyEditor(addPredecessorButton.current, 'predecessor');
      else focusInSection(dependencySection, 'button:not(:disabled)');
    } else if (action === 'document') focusInSection(documentSection, 'input[type="search"]:not(:disabled)');
    else attachmentControls.current?.pickFiles();
  };
  function cancelDelete() {
    setDeleteConfirm(false);
    requestAnimationFrame(() => cloneCreationTrigger.current?.focus({ preventScroll: true }));
  }
  return <>
    <div className="issue-panel-backdrop" inert={nestedModalOpen || Boolean(previewDocument)} onMouseDown={event => {
      if (event.target === event.currentTarget && !saving && !nestedModalOpen && !dependencyBusyRef.current && !jiraDeadlinePendingRef.current) closePanel();
    }}><aside ref={issuePanel} className="issue-detail-panel relative" role="dialog" aria-modal="true" aria-labelledby="issue-panel-heading"
      style={layout.panelWidth === null ? undefined : { '--issue-panel-width': `${layout.panelWidth}px` } as CSSProperties}
      tabIndex={manageFocus ? -1 : undefined} onKeyDown={manageFocus ? keepIssuePanelFocus : undefined}>
    <ResizeHandle label="업무 상세 너비 조절" className="max-[700px]:hidden" value={panelWidth} min={ISSUE_PANEL_MIN_WIDTH} max={panelMaxWidth}
      dragWidth={(start, startX, clientX) => dragIssuePanelWidth(start, startX, clientX, viewportWidth)}
      keyboardWidth={(width, key) => keyboardLayoutWidth(width, key, ISSUE_PANEL_MIN_WIDTH, panelMaxWidth)}
      onWidthChange={(width, persist) => updateLayout({ panelWidth: width }, persist)}
      onReset={() => updateLayout({ panelWidth: null }, true)} />
    <header className="issue-panel-header">
      <div className="issue-panel-breadcrumb"><IssueTypeIcon type={issue.type} data={data} projectId={issue.projectId} /><span>{data.projects.find(p => p.id === issue.projectId)?.name}</span><ChevronRight size={13} /><strong>{issue.key}</strong></div>
      <div className="flex shrink-0 items-center gap-1.5">
        <FavoriteAction type="issue" id={issue.id} />
        <NotificationSubscriptionButton actorId={props.actorId} targetType="issue" targetId={issue.id} notify={notify} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button ref={node => { cloneCreationTrigger.current = node; projectMoveTrigger.current = node; }}
              variant="ghost" size="icon" type="button" aria-label="업무 동작 더 보기" title="업무 동작 더 보기"><Ellipsis size={18} aria-hidden="true" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent onCloseAutoFocus={event => {
            // A chosen action opens its own dialog, which takes focus.
            if (menuActionChosen.current) { menuActionChosen.current = false; event.preventDefault(); }
          }}>
            <DropdownMenuItem disabled={cloneDisabled} onSelect={() => { menuActionChosen.current = true; setCloneCreation(issue); }}>
              <Copy aria-hidden="true" />업무 복제
            </DropdownMenuItem>
            {canMoveProject && <DropdownMenuItem disabled={moveDisabled} onSelect={() => {
              menuActionChosen.current = true;
              setProjectMove({ draftMessage: projectMoveDraftMessage() });
            }}><FolderInput aria-hidden="true" />프로젝트 이동</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => {
              menuActionChosen.current = true;
              startSection('gitlab');
              focusInSection(gitlabSection, 'h3');
            }}><GitMerge aria-hidden="true" />GitLab 연결</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={saving} onSelect={() => {
              menuActionChosen.current = true;
              setDeleteDraftLabels(dirtyDraftLabels(childDrafts.current));
              setDeleteConfirm(true);
            }}><Trash2 aria-hidden="true" />휴지통으로 이동</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="ghost" size="icon" type="button" aria-expanded={propertiesVisible} onClick={toggleProperties}
          aria-label={propertiesVisible ? '속성 접기' : '속성 펴기'} title={propertiesVisible ? '속성 접기' : '속성 펴기'}>
          {propertiesVisible ? <PanelRightClose size={18} aria-hidden="true" /> : <PanelRightOpen size={18} aria-hidden="true" />}
        </Button>
        <Button ref={closeButton} variant="ghost" size="icon" onClick={closePanel} disabled={saving || dependencyBusy || commenting || linking || jiraDeadlinePending} aria-label="업무 상세 닫기"><X size={20} /></Button>
      </div>
    </header>
    {reviewPosition && onAdvanceReview && <nav className="grid shrink-0 grid-cols-[auto_1fr_auto] items-center gap-1.5 border-b border-border-subtle bg-surface-2 px-6 py-2 text-sm text-fg-secondary max-[700px]:px-5" aria-label="업무 검토 순서">
      <Button ref={previousReviewButton} variant="outline" className="gap-1 px-2" type="button" aria-label="이전 업무" title={reviewPosition.previous?.key}
        disabled={reviewBusy || !reviewPosition.previous} onClick={() => onAdvanceReview('previous')}>
        <ChevronLeft size={15} aria-hidden="true" />이전 업무
      </Button>
      <span className="text-center tabular-nums" role="status">{reviewPosition.total.toLocaleString('ko-KR')}개 중 {reviewPosition.position.toLocaleString('ko-KR')}번째</span>
      <Button ref={nextReviewButton} variant="outline" className="gap-1 px-2" type="button" aria-label="다음 업무" title={reviewPosition.next?.key}
        disabled={reviewBusy || !reviewPosition.next} onClick={() => onAdvanceReview('next')}>
        다음 업무<ChevronRight size={15} aria-hidden="true" />
      </Button>
    </nav>}
    {deleteConfirm && <div role="alertdialog" aria-labelledby={`${deleteDialogId}-title`} aria-describedby={`${deleteDialogId}-detail`}
      className="mx-6 mt-3 flex shrink-0 flex-wrap items-start justify-between gap-3 rounded-md border border-danger-border bg-danger-subtle px-3 py-2.5"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (!saving) cancelDelete();
      }}>
      <div className="min-w-0 flex-1">
        <strong id={`${deleteDialogId}-title`} className="text-sm font-semibold text-danger-fg">{issue.key} 업무를 휴지통으로 옮길까요?</strong>
        <p id={`${deleteDialogId}-detail`} className="m-0 mt-0.5 text-sm text-fg-secondary">
          휴지통에서 업무를 복원할 수 있습니다. 이미 기록한 작업 시간은 프로젝트 보고서에 남습니다.
          {(dirty || commentDraft.body.trim() || commentEditing.dirty) && ' 저장하지 않은 편집과 보내지 않은 댓글은 사라집니다.'}
          {deleteDraftLabels && ` 작성 중인 ${deleteDraftLabels}도 사라집니다.`}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button ref={deleteCancelButton} type="button" size="sm" variant="ghost" onClick={cancelDelete} disabled={saving}>취소</Button>
        <Button type="button" size="sm" variant="destructive" onClick={() => void deleteIssue()}
          disabled={saving || commenting || Boolean(commentEditing.operation)}>휴지통으로 이동</Button>
      </div>
    </div>}
    <div className="flex min-h-0 flex-1">
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="issue-panel-title">
      <span className="issue-type-label">
        <IssueTypeIcon type={issue.type} data={data} projectId={issue.projectId} />{issueTypeMeta(data, issue.projectId, issue.type).name}
      </span>
      <h2 id="issue-panel-heading">{issue.title}</h2>
      {(compact || !propertiesVisible) && <IssueSummaryChips issue={displayIssue} data={data} save={saveProperty} disabled={propertiesDisabled}
        statusRequest={propertiesVisible ? null : statusRequest} onStatusRequestHandled={() => setStatusRequest(null)} />}
      {previousKeys.length > 0 && <div className="issue-panel-key-history">
        <span>이전 티켓 번호</span>
        <ul aria-label="이전 티켓 번호" role="list">
          {previousKeys.map(alias => <li key={`${alias.source}:${alias.key}`}>{issueSearchAliasLabel(alias)}</li>)}
        </ul>
      </div>}
      {parent && <button className="issue-parent-link" onClick={() => navigateIssue(parent.id)}>
        상위 업무 · {parent.key} {parent.title}<ArrowRight size={13} />
      </button>}
      {createdClone && data.issues.some(value => value.id === createdClone.id) && <Button ref={createdCloneLink} variant="outline" type="button"
        onClick={() => navigateIssue(createdClone.id)}>{createdClone.key} 복제 업무 열기<ArrowRight size={14} aria-hidden="true" /></Button>}
    </div>
    <div className="issue-panel-content">{compact && propertiesPanel}
      {hasTextConflict(conflict) && <div role="alert" className="mb-4 flex flex-wrap items-start justify-between gap-3 rounded-md border border-warning-border bg-warning-subtle px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <strong className="text-sm font-semibold text-warning-fg">다른 사람의 변경사항이 있습니다</strong>
          <p className="m-0 mt-0.5 text-sm text-fg-secondary">내가 쓴 {conflict.title && conflict.body ? '제목·본문' : conflict.title ? '제목' : '본문'}은 그대로 남아 있고 아직 저장하지 않았습니다. 최신 내용을 보거나 내 내용으로 덮어써 주세요.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => void showLatestText()}>최신 내용 보기</Button>
          <Button type="button" size="sm" onClick={() => void overwriteWithMyText()}>내 내용으로 덮어쓰기</Button>
        </div>
      </div>}
      {restoredNotice && <div role="note" className="mb-4 flex items-center justify-between gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-1.5">
        <p className="m-0 text-sm text-info-fg">저장하지 않은 본문을 복원했습니다</p>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="복원 알림 닫기" title="복원 알림 닫기"
          onClick={() => setRestoredNotice(false)}><X aria-hidden="true" /></Button>
      </div>}
      <div className="issue-detail-form">
        <label className={issueFormLabel}>제목<Input aria-label="제목" className="font-semibold" value={draft.title} maxLength={300}
          onChange={event => editText({ title: event.target.value })} onBlur={flushText}
          onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); flushText(); } }} /></label>
        {!draft.title.trim() && <p className="-mt-3 mb-0 text-sm text-danger-fg" role="alert">제목을 입력하면 저장합니다.</p>}
        <Suspense fallback={<IssueBodyLoading />}><IssueBodyEditor key={`${issue.id}:${props.actorId}:${bodyEditorRevision}`} value={draft.description} format={formatOf(draft)} disabled={saving}
          onChange={change => editText(change)} onBlur={flushText} onUploadingChange={changeBodyUploading} uploadImage={uploadBodyImage}
          openMigratedDocument={data.confluenceMigrationOrigins ? {
            origins: data.confluenceMigrationOrigins,
            open: async ({ documentId, sectionId }, signal) => {
              if (!data.documents.some(document => document.id === documentId)) await refresh();
              if (!signal.aborted) openDocument(documentId, sectionId);
            },
          } : undefined} /></Suspense>
        {error && <div className={issueFormError}>
          <div role="alert">{error.message}</div>
        </div>}
        <div role="status" className="-mt-2 flex min-h-7 flex-wrap items-center gap-2 text-xs text-fg-tertiary">
          {textSave.failure ? <>
            <span className="text-danger-fg">저장하지 못했습니다</span>
            <span className="text-fg-tertiary">{textSave.failure.message}</span>
            <Button type="button" size="sm" variant="outline" onClick={retryText}><RotateCcw aria-hidden="true" />다시 시도</Button>
          </> : textSave.saving ? '저장 중…'
            : bodyUploading ? '이미지를 올린 뒤 저장합니다'
            : textSave.savedAt ? `마지막 저장 · ${relativeTime(textSave.savedAt)}` : null}
        </div>
      </div>
      {linkedMilestones.length > 0 && <section className={issueRelatedSection} aria-label="연결된 이정표">
        <h3 className={issueRelatedHeading}><Flag size={16} aria-hidden="true" />연결된 이정표 <span className={issueHeadingCount}>{linkedMilestones.length}</span></h3>
        <ul className="m-0 list-none p-0" role="list">
          {linkedMilestones.map(item => <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border-subtle py-2" key={item.id}>
            <div className="grid min-w-0 gap-0.5 [overflow-wrap:anywhere]"><strong>{item.title}</strong><small className="text-fg-tertiary"><time dateTime={item.date}>{item.date}</time> · {item.status === 'reached' ? '달성' : '예정'}</small></div>
            <Button asChild variant="ghost"><a href={`#/${encodeURIComponent(item.projectId)}/gantt?${new URLSearchParams({ milestone: item.id })}`}
              aria-label={`${item.title} 간트에서 보기`} onClick={event => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault(); onOpenMilestone(item.id);
              }}><SquareChartGantt size={15} aria-hidden="true" />간트에서 보기</a></Button>
          </li>)}
        </ul>
      </section>}
      <IssueActionBar onAction={startAction} disabled={saving} />
      {showDependencies && <section ref={dependencySection} className={issueRelatedSection} aria-label="업무 의존성">
        <div className={sectionHeader}>
          <h3 className={sectionHeading}><Link2 size={16} aria-hidden="true" />업무 의존성 <span className={issueHeadingCount}>{dependencies.length}</span></h3>
          <div className={sectionActions}>
            <Button ref={addPredecessorButton} variant="outline" type="button" disabled={!hasOtherIssueInProject || saving || dependencyBusy}
              onClick={event => openDependencyEditor(event.currentTarget, 'predecessor')}><Plus size={14} aria-hidden="true" />선행 업무 추가</Button>
            <Button variant="outline" type="button" disabled={!hasOtherIssueInProject || saving || dependencyBusy}
              onClick={event => openDependencyEditor(event.currentTarget, 'successor')}><Link2 size={14} aria-hidden="true" />기존 후행 업무 연결</Button>
            {(['predecessor', 'successor'] as const).map(direction => (
              <Button key={direction} variant="outline" type="button" disabled={saving || dependencyBusy}
                onClick={event => setScheduleIssueCreation({ link: { direction, issue }, opener: event.currentTarget })}>
                <Plus size={14} aria-hidden="true" />새 {direction === 'predecessor' ? '선행' : '후행'} 업무 추가
              </Button>
            ))}
          </div>
        </div>
        {!dependencies.length && <p className={issueSectionEmpty}>연결된 선행·후행 업무가 없습니다.</p>}
        {dependencies.map(dependency => {
          const otherIsSuccessor = dependency.predecessorId === issueId;
          const related = data.issues.find(value => value.id === (otherIsSuccessor ? dependency.successorId : dependency.predecessorId));
          if (!related) return null;
          return <div className="issue-schedule-relation" key={dependency.id}>
            <button type="button" className="issue-related-row" data-related-schedule-issue={related.id} onClick={() => navigateIssue(related.id)}>
              <span className="muted">{otherIsSuccessor ? '후행' : '선행'}</span>
              <span className="issue-key">{related.key}</span>
              <span className="issue-dependency-description"><span>{related.title}</span><small>{dependencyLabel(dependency)}</small></span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
            <div className="flex shrink-0 gap-0.5 pr-1">
              <Button type="button" variant="ghost" size="icon" aria-label={`${related.key} 연결 수정`} title="연결 수정" disabled={saving || dependencyBusy}
                onClick={event => openDependencyEditor(event.currentTarget, otherIsSuccessor ? 'successor' : 'predecessor', dependency)}><Pencil size={15} aria-hidden="true" /></Button>
              <Button type="button" variant="ghost" size="icon" aria-label={`${related.key} 연결 해제`} title="연결 해제" disabled={saving || dependencyBusy}
                onClick={event => void unlinkDependency(dependency, event.currentTarget)}><X size={15} aria-hidden="true" /></Button>
            </div>
          </div>;
        })}
      </section>}
      {showChildren && <section className={issueRelatedSection} aria-label="하위 업무">
        <div className="mb-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <h3 className={sectionHeading}><ListTree size={16} aria-hidden="true" />하위 업무 <span className={issueHeadingCount}>{children.length}</span></h3>
          {children.length > 0 && <span className="text-xs text-fg-tertiary">완료 {completedChildren}개</span>}
          <Button ref={childCreationTrigger} variant="outline" className="ms-auto" type="button" disabled={saving} onClick={() => setChildCreation(issue)}>
            <Plus size={14} aria-hidden="true" />하위 업무 추가
          </Button>
        </div>
        {children.map(({ child, status }) => <button type="button" className="issue-related-row" key={child.id} onClick={() => navigateIssue(child.id)}>
          <IssueTypeIcon type={child.type} data={data} projectId={child.projectId} /><span className="issue-key">{child.key}</span><span>{child.title}</span>
          <span className="issue-related-status" style={{ color: readableTint(status.color, LAYER_1_HEX) }}>{status.label}</span><ChevronRight size={14} aria-hidden="true" />
        </button>)}
      </section>}
      <div hidden={!showRelations}><IssueRelations issue={savedRelationIssue} data={data} actorId={props.actorId} openIssue={navigateIssue} refresh={refresh} notify={notify}
        refreshKey={relationsRefreshKey} disabled={saving || dependencyBusy} controlsRef={relationControls} highlightOpenBlockers={Boolean(statusFailure?.openBlockers)}
        duplicateCloseDisabled={propertySaving}
        hasUnsavedStatus={overlays.has('typeStatus')} onDuplicateClosed={reflectDuplicateClosure}
        onCreateBlockedIssue={opener => setBlockedIssueCreation({ issue: savedRelationIssue, opener })}
        onDraftChange={trackRelationDraft} onReviewSchedule={openRelationScheduleReview} onContentChange={setRelationContent} /></div>
      {showDocuments && <section ref={documentSection} className={cn(issueRelatedSection, 'issue-linked-documents')} aria-label="연결된 문서">
        <div className={sectionHeader}>
          <h3 className={sectionHeading}><FileText size={16} aria-hidden="true" /> 연결된 문서 <span className={issueHeadingCount}>{linkedDocuments.length}</span></h3>
          <Button ref={linkedDocumentOpener} variant="outline" type="button" aria-haspopup="dialog"
            disabled={saving || dependencyBusy || linking || commenting || Boolean(commentEditing.operation)} onClick={() => setLinkedDocumentCreation(true)}>
            <Plus size={14} aria-hidden="true" />새 연결 문서 만들기
          </Button>
        </div>
        {linkNotice && <div className="mt-1.5 mb-2.5 grid justify-items-start gap-1.5">
          <p className={cn(issueFormError, 'm-0')} role="alert">{linkNotice.message}</p>
          {linkNotice.reload && <Button variant="outline" type="button" disabled={linking}
            onClick={event => void reloadLinkedDocuments(event.currentTarget)}>문서 연결 다시 불러오기</Button>}
        </div>}
        {linkedDocuments.map(link => {
          const doc = data.documents.find(d => d.id === link.documentId);
          if (!doc) return null;
          const source = link.documentSource;
          return <div key={link.id}>
            {linkedDocumentRow(doc, link)}
            {source && <section className="issue-decision-source" aria-label="결정 근거">
              <h4>결정 근거</h4>
              <blockquote>{source.text}</blockquote>
              <Suspense fallback={<p className={issueSectionEmpty} role="status">원문 저장본 열기를 준비하는 중…</p>}>
                <DocumentDecisionRevision key={source.revisionId} data={data} documentId={doc.id} revisionId={source.revisionId} label={doc.title}
                  selection={source} />
              </Suspense>
            </section>}
          </div>;
        })}
        <ResourceLinkPicker kind="document" items={availableDocuments} projects={data.projects} busy={linking} onLink={linkDocument} />
      </section>}
      {bodyOnlyReferences.length > 0 && <section className={cn(issueRelatedSection, 'issue-linked-documents')} aria-label="본문에서 이 업무를 참조한 문서">
        <h3 className={issueRelatedHeading}><Link2 size={16} aria-hidden="true" /> 본문에서 이 업무를 참조한 문서 <span className={issueHeadingCount}>{bodyOnlyReferences.length}</span></h3>
        {bodyOnlyReferences.map(({ document }) => <div key={document.id}>{linkedDocumentRow(document)}</div>)}
      </section>}
      <AtlassianLinks targetType="issue" targetId={issue.id} actorId={props.actorId} notify={notify} />
      <div ref={gitlabSection} hidden={!showGitlab}><IssueGitlabActivity key={gitlabActivityId} issueId={issue.id} issueKey={issue.key} issueVersion={issue.version} links={gitlabLinks} refresh={refresh} notify={notify}
        data={data} projectId={issue.projectId} actorId={props.actorId} openIssue={openIssue}
        gitlabActivitySelection={gitlabActivitySelection} gitlabActivityId={gitlabActivityId} gitlabActivityFocusRef={gitlabActivityFocusRef}
        onCopyActivityLink={onCopyGitlabActivityLink}
        commentActions={{ disabled: commenting || Boolean(commentRequestId), add: appendGitlabActivityToComment }}
        disabled={saving || dependencyBusy} onDraftChange={trackGitlabDraft} isCurrentStatusSuggestion={isCurrentGitlabStatusSuggestion}
        canPrepareStatusSuggestion={canPrepareGitlabStatusSuggestion} onPrepareStatusSuggestion={prepareGitlabStatusSuggestion} /></div>
      <div hidden={!automationContent}><IssueAutomationHistory issueId={issue.id} issueVersion={issue.version} links={gitlabLinks} users={data.users} refresh={refresh}
        canPrepareStatus={canPrepareAutomationStatus} onPrepareStatus={prepareAutomationStatus} onContentChange={setAutomationContent} /></div>
      <section className={issueRelatedSection} hidden={!showAttachments}><Attachments resourceType="issue" resourceId={issueId} actorId={props.actorId} notify={notify}
        onChanged={refresh} onContentChange={setAttachmentContent} controlsRef={attachmentControls} /></section>
      <IssueActivityTabs value={tab} onChange={setTab} panels={{ comments: <section className="issue-comments">
        <h3 ref={commentsHeading} tabIndex={-1} aria-describedby={missingFocusedComment ? 'issue-comment-unavailable' : undefined}
          className="m-0 mb-3 flex items-center gap-2 text-sm font-semibold text-fg-secondary">
          <MessageSquare size={16} aria-hidden="true" /> 댓글 <span className="text-2xs font-normal text-fg-tertiary">{comments.length}</span>
        </h3>
        {missingFocusedComment && <p id="issue-comment-unavailable" className={issueSectionEmpty}>댓글을 찾을 수 없습니다.</p>}
        {loadingComments ? <p className={issueSectionEmpty}>댓글을 불러오는 중…</p> : comments.length === 0 ? <p className={issueSectionEmpty}>논의와 결정사항을 남겨주세요.</p> : comments.map(comment => {
          const user = data.users.find(value => value.id === comment.authorId);
          return <article id={`issue-comment-${comment.id}`} key={comment.id} className="issue-comment" tabIndex={-1}>
            <span className="issue-avatar" style={{ background: readableFill(user?.color) || 'var(--chart-7)' }}>{user?.name.slice(0, 1) || '?'}</span>
            <div>
              <header><strong>{user?.name || '알 수 없는 사용자'}</strong><time title={comment.createdAt}>{relativeTime(comment.createdAt)}</time>
                <CommentEditedMark comment={comment} />
                <CommentEditButton comment={comment} editing={commentEditing} disabled={commenting || saving} />
                <CommentTrashButton comment={comment} actorId={props.actorId} notify={notify} refresh={refresh}
                  disabled={commenting || saving || commentEditing.current?.base.id === comment.id}
                  onArchived={removed => setComments(previous => previous.filter(value => value.id !== removed.id))} />
              </header>
              <CommentEditBody comment={comment} editing={commentEditing} users={data.users} />
              {comment.jiraOriginalLinksAvailable && <JiraOriginalCommentLinks key={props.actorId} commentId={comment.id} actorId={props.actorId} />}
            </div>
          </article>;
        })}
        {commentEditing.current && !comments.some(comment => comment.id === commentEditing.current?.base.id) &&
          <CommentEditBody comment={commentEditing.current.base} editing={commentEditing} users={data.users} />}
        {commentError && <div className={issueFormError} role="alert">{commentError}</div>}
        <form onSubmit={addComment}>
          <CommentMentionInput className="leading-relaxed" placeholder="댓글을 작성하세요…" aria-label="댓글 내용" draft={commentDraft} textareaRef={commentField}
            onChange={value => { setCommentError(''); storeCommentDraft(value); }} users={data.users} rows={3} required maxLength={ISSUE_COMMENT_LENGTH_LIMIT}
            readOnly={commenting || Boolean(commentRequestId)} />
          {commentDraft.body.trim() && !commentStored && <p className={issueFormError} role="status">이 탭에 댓글 초안을 보관하지 못했습니다.</p>}
          <div className="mt-2 flex justify-end"><Button variant="outline" disabled={!commentDraft.body.trim() || commenting} type="submit"><Plus size={14} />
            {commenting ? '등록 중…' : commentRequestId ? '등록 결과 다시 확인' : '댓글 등록'}</Button></div>
        </form>
      </section>,
      history: <>
        <IssueChangeHistory issueId={issue.id} issueVersion={issue.version} />
        <section className="issue-activity-list" aria-label="Donefac 변경 이력">
          <h3 className="m-0 mb-3.5 text-base text-fg-secondary">Donefac 변경 이력</h3>
          {activities.length ? activities.map(activity => {
            const user = data.users.find(candidate => candidate.id === activity.actorId);
            return <article key={activity.id}>
              <span className="issue-activity-dot"><Check size={12} aria-hidden="true" /></span>
              <div><p><strong>{user?.name || '시스템'}</strong> · {activity.detail || activity.action}</p>
                <time dateTime={activity.createdAt}>{new Date(activity.createdAt).toLocaleString('ko-KR')}</time></div>
            </article>;
          }) : <p>아직 Donefac 변경 이력이 없습니다.</p>}
        </section>
        <IssueJiraStatusHistory issueId={issue.id} />
      </>,
      worklogs: <IssueWorklogs issueId={issue.id} actorId={props.actorId} users={data.users}
        notify={notify} onChanged={refresh} onDraftChange={trackWorklogDraft}/>,
      reservations: <TimeReservations issue={issue} actorId={props.actorId} users={data.users} restoreGeneration={data.restoreGeneration}
        notify={notify} onDraftChange={trackReservationDraft} onChanged={refresh} />,
      source: <>
        <JiraDeadlineRecovery issueId={issue.id} issueVersion={issue.version} actorId={props.actorId}
          blockedReason={deadlineRecoveryBlocked} onPendingChange={trackJiraDeadlinePending}
          onObserved={() => refresh()} />
        <SourceOrigins resourceType="issue" resourceId={issue.id} />
      </>,
    }} /></div>
    </div>
    {!compact && propertiesVisible && <div className="relative w-(--issue-properties-width) shrink-0 border-l border-border-subtle"
      style={{ '--issue-properties-width': `${propertiesWidth}px` } as CSSProperties}>
      <ResizeHandle label="속성 열 너비 조절" value={propertiesWidth} min={ISSUE_PROPERTIES_MIN_WIDTH} max={ISSUE_PROPERTIES_MAX_WIDTH}
        dragWidth={dragIssuePropertiesWidth}
        keyboardWidth={(width, key) => keyboardLayoutWidth(width, key, ISSUE_PROPERTIES_MIN_WIDTH, ISSUE_PROPERTIES_MAX_WIDTH)}
        onWidthChange={(width, persist) => updateLayout({ propertiesWidth: width }, persist)}
        onReset={() => updateLayout({ propertiesWidth: null }, true)} />
      <div className="h-full overflow-y-auto">{propertiesPanel}</div>
    </div>}
    </div>
    </aside></div>
    {previewDocument && <IssueDocumentPreview key={previewDocument.id} data={data} actorId={props.actorId} projectId={props.projectId} document={previewDocument}
      referenceIssueId={bodyReferences.has(previewDocument.id) ? issueId : undefined}
      onClose={onCloseDocumentPreview} onOpenDocument={() => navigateDocument(previewDocument.id)}
      openIssue={id => { if (id === issueId) onCloseDocumentPreview(); else navigateIssue(id); }} openDocument={navigateDocument} />}
    {scheduleSaveReview && <IssueScheduleSaveReview preview={scheduleSaveReview.preview} issues={data.issues} issueId={issueId}
      busy={dateReviewBusy} staleMessage={scheduleSaveReview.staleMessage} onClose={cancelScheduleSaveReview}
      onReviewAgain={() => void reviewDates(scheduleSaveReview.change, true)} onSave={confirmScheduleSaveReview} />}
    {childCreation && <NewIssueModal {...props} parentIssue={childCreation} onClose={closeChildCreation} />}
    {cloneCreation && <NewIssueModal {...props} cloneIssue={cloneCreation} onClose={closeCloneCreation}
      onCloneCreated={showCreatedClone} refresh={refreshIssueRelations} />}
    {projectMove && <IssueProjectMove data={data} issue={issue} draftMessage={projectMove.draftMessage} beforeApply={projectMoveDraftMessage}
      onDraftChange={trackProjectMoveDraft} onClose={closeProjectMove} refresh={refreshIssueRelations} />}
    {linkedDocumentCreation && <IssueLinkedDocumentCreate data={data} issue={issue} actorId={props.actorId} refresh={refresh}
      onDraftChange={trackLinkedDocumentDraft} onClose={closeLinkedDocumentCreation} onCreated={showCreatedLinkedDocument} />}
    {scheduleIssueCreation && <NewIssueModal {...props} scheduleLink={scheduleIssueCreation.link}
      onClose={closeScheduleIssueCreation} onScheduleIssueCreated={focusCreatedScheduleIssue} />}
    {blockedIssueCreation && <NewIssueModal {...props} blockedByIssue={blockedIssueCreation.issue}
      onClose={closeBlockedIssueCreation} refresh={refreshIssueRelations} />}
    {rowScheduleEdit && <GanttRowScheduleEdit issue={rowScheduleEdit.issue} initialDates={rowScheduleEdit.initialDates}
      initialDateDraft={rowScheduleEdit.initialDateDraft} datesFromGantt={Boolean(rowScheduleEdit.ganttDateDraft)}
      issues={data.issues} workspaceProjects={data.projects} issueAliases={data.issueAliases}
      incomingTeamBlockers={teamBlockers.incoming.get(rowScheduleEdit.issue.id)}
      outgoingTeamBlockers={teamBlockers.outgoing.get(rowScheduleEdit.issue.id)}
      dependencies={data.dependencies} calendar={data.calendars?.find(value => value.projectId === rowScheduleEdit.issue.projectId)}
      actorId={props.actorId} undoScope={scheduleUndoScope ?? undefined} notify={notify} refresh={refresh} onDraftChange={trackRowScheduleDraft}
      onClose={closeRowScheduleEdit} onApplied={reflectRowScheduleEdit} />}
    {teamFollowUp && (teamFollowUp.choosing ? <GanttTeamFollowUpChooser source={teamFollowUp.source} choices={teamFollowUp.choices}
      projects={data.projects} onChoose={chooseTeamFollowUps} onClose={closeTeamFollowUp} />
      : scheduleUndoScope && <GanttCascadeDialog teamFollowUp={teamFollowUp} projects={data.projects} restoreGeneration={data.restoreGeneration} actorId={props.actorId} undoScope={scheduleUndoScope}
        onClose={closeTeamFollowUp} onApplied={reflectTeamFollowUp} onBusyChange={trackTeamFollowUpBusy}
        onInputDirtyChange={trackTeamFollowUpDirty} onOutcomeUnknownChange={trackTeamFollowUpOutcome} />)}
    {dependencyEditor && <GanttDependencyModal issues={data.issues} issueAliases={data.issueAliases} dependency={editingDependency}
      anchor={dependencyEditor.otherRole ? { issueId, otherRole: dependencyEditor.otherRole } : undefined}
      relationReview={relationScheduleReview && { sourceIssueId: relationScheduleReview.relation.sourceIssueId,
        targetIssueId: relationScheduleReview.relation.targetIssueId, mode: relationScheduleReview.mode }}
      staleMessage={staleDependencyMessage} busy={dependencyBusy}
      onClose={closeDependencyEditor} onSubmit={saveDependency} onDraftChange={trackDependencyDraft} />}
  </>;
}

