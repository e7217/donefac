'use client';

import type { PointerEventHandler } from 'react';
import type { Issue } from '../../shared/types';
import './issue-hierarchy-context.css';

export function buildIssueHierarchy(issues: readonly Issue[]) {
  const byId = new Map(issues.map(issue => [issue.id, issue]));
  const parents = new Map<string, Issue>();
  const childCounts = new Map<string, number>();
  for (const issue of issues) {
    const parent = issue.parentId ? byId.get(issue.parentId) : undefined;
    if (!parent || parent.projectId !== issue.projectId || parent.id === issue.id) continue;
    parents.set(issue.id, parent);
    childCounts.set(parent.id, (childCounts.get(parent.id) ?? 0) + 1);
  }
  return { parents, childCounts };
}

export function IssueHierarchyContext({ issueId, hierarchy, openIssue, disabled = false, childSchedule, inline = false }: {
  issueId: string;
  /** Same line as the title in one-line rows: no chip borders, short visible text, full text for screen readers. */
  inline?: boolean;
  hierarchy: ReturnType<typeof buildIssueHierarchy>;
  openIssue: (id: string) => void;
  disabled?: boolean;
  childSchedule?: {
    label: string;
    disabled: boolean;
    onOpen: (opener: HTMLButtonElement) => void;
    onPointerDown: PointerEventHandler<HTMLButtonElement>;
  };
}) {
  const parent = hierarchy.parents.get(issueId);
  const childCount = hierarchy.childCounts.get(issueId) ?? 0;
  if (!parent && childCount === 0) return null;

  return <div className={inline ? 'issue-hierarchy-context is-inline' : 'issue-hierarchy-context'}>
    {parent && <button type="button" className="issue-hierarchy-parent" disabled={disabled}
      aria-label={`상위 업무 열기 ${parent.key} ${parent.title}`} title={`상위 업무 ${parent.key} · ${parent.title}`}
      onClick={() => openIssue(parent.id)}>{inline ? <><span aria-hidden="true">↑</span>{parent.key}</> : <>상위 {parent.key}</>}</button>}
    {childCount > 0 && (childSchedule ? <button type="button" className="issue-hierarchy-parent issue-hierarchy-children"
      aria-label={childSchedule.label} title={childSchedule.label} disabled={disabled || childSchedule.disabled}
      data-gantt-focus-control="" onPointerDown={childSchedule.onPointerDown}
      onClick={event => childSchedule.onOpen(event.currentTarget)}>{inline ? <><span aria-hidden="true">하위 {childCount}</span><span className="sr-only">하위 업무 {childCount}개</span></> : `하위 업무 ${childCount}개`}</button>
      : inline ? <span className="issue-child-mark issue-hierarchy-children" title={`하위 업무 ${childCount}개`}>
        <span aria-hidden="true">하위 {childCount}</span><span className="sr-only">하위 업무 {childCount}개</span></span>
      : <span className="issue-child-mark issue-hierarchy-children">하위 업무 {childCount}개</span>)}
  </div>;
}
