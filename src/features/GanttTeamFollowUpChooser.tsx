'use client';

import { useId, useRef, useState } from 'react';
import { MAX_TEAM_FOLLOW_UP_RELATIONS, type Issue, type Project, type TeamScheduleBlocker } from '../../shared/types';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { DialogDescription, DialogFooter, DialogTitle } from '@/src/components/ui/dialog';
import { GanttReviewDialog } from './GanttReviewDialog';

export type TeamFollowUpChoice = { relation: TeamScheduleBlocker; target: Issue };

type Props = {
  source: Pick<Issue, 'key' | 'title'>;
  choices: readonly TeamFollowUpChoice[];
  projects: readonly Pick<Project, 'id' | 'key' | 'name'>[];
  reviewedIds?: readonly string[];
  onChoose: (choices: readonly TeamFollowUpChoice[]) => void;
  onClose: () => void;
};

export function GanttTeamFollowUpChooser({ source, choices, projects, reviewedIds, onChoose, onClose }: Props) {
  const heading = useId();
  const firstChoice = useRef<HTMLButtonElement>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set(reviewedIds));
  const projectById = new Map(projects.map(project => [project.id, project]));
  const selected = choices.filter(({ relation }) => selectedIds.has(relation.id));
  const atLimit = selected.length >= MAX_TEAM_FOLLOW_UP_RELATIONS;

  function selectRelation(id: string, checked: boolean) {
    setSelectedIds(previous => {
      if (checked && previous.size >= MAX_TEAM_FOLLOW_UP_RELATIONS) return previous;
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /* Modal like the native <dialog>.showModal() it replaced: the page and any review under it are inert. The opener restores
     focus itself, and the native dialog never closed on an outside click. */
  return <GanttReviewDialog modal onDismiss={onClose} className="gantt-team-follow-up-chooser block w-[min(28rem,calc(100vw-24px))] max-w-none max-h-[calc(100dvh-24px)] rounded-lg p-4 sm:max-w-none"
      onOpenAutoFocus={event => { event.preventDefault(); firstChoice.current?.focus({ preventScroll: true }); }}>
      <DialogTitle>{reviewedIds ? '최신 후행 업무 선택' : '후행 업무 선택'}</DialogTitle>
      <DialogDescription className="mt-1.5 text-base text-fg-primary [overflow-wrap:anywhere]"><strong>{source.key}</strong> · {source.title}</DialogDescription>
      <p className="mt-1.5 mb-0 [overflow-wrap:anywhere]">함께 검토할 후행 업무를 선택하세요. 선행 날짜를 바꾸면 이 업무에서 이어지는 활성 Donefac 차단 관계도 계산합니다.{choices.some(choice => choice.relation.origin === 'jira') &&
        ' Jira 이관 관계는 직접 선택한 연결을 포함합니다.'}</p>
      <div className="mt-2 flex items-center justify-between gap-1.5 text-sm">
        <span role="status">{selected.length}개 선택{choices.length > MAX_TEAM_FOLLOW_UP_RELATIONS &&
          ` · 최대 ${MAX_TEAM_FOLLOW_UP_RELATIONS}개`}</span>
        {choices.length <= MAX_TEAM_FOLLOW_UP_RELATIONS && <Button type="button" variant="ghost"
          disabled={selected.length === choices.length} onClick={() => setSelectedIds(new Set(choices.map(({ relation }) => relation.id)))}>
          모두 선택
        </Button>}
      </div>
      <ul role="list" aria-label="차단되는 후행 업무" className="my-3 grid list-none gap-1.5 p-0">{choices.map((choice, index) => {
        const { relation, target } = choice;
        const project = projectById.get(target.projectId);
        const details = `${heading}-choice-${index}`;
        const checked = selectedIds.has(relation.id);
        return <li key={relation.id} className="grid grid-cols-[32px_minmax(0,1fr)] items-stretch gap-1">
          <label className="grid cursor-pointer place-items-center">
            <Checkbox aria-label={`${target.key} 함께 검토`} aria-describedby={details} checked={checked}
              disabled={!checked && atLimit} onCheckedChange={value => selectRelation(relation.id, value === true)} />
          </label>
          <Button ref={index === 0 ? firstChoice : undefined} type="button" variant="outline" aria-label={`${target.key} 일정 검토`}
            aria-describedby={details} onClick={() => onChoose([choice])}
            className="grid h-auto min-h-11 w-full grid-cols-[max-content_minmax(0,1fr)] items-start gap-2 py-1.5 text-left whitespace-normal [overflow-wrap:anywhere]">
            <strong>{target.key}</strong>
            <span id={details}>
              <span>{target.title}</span>
              <small className="mt-0.5 block text-fg-secondary">{project ? `${project.key} · ${project.name}` : '프로젝트 확인 불가'}{relation.origin === 'jira' && ' · Jira 이관 관계'}</small>
            </span>
          </Button>
        </li>;
      })}</ul>
      <DialogFooter className="flex-row flex-wrap justify-end gap-1.5">
        <Button type="button" variant="ghost" onClick={onClose}>취소</Button>
        <Button type="button" disabled={!selected.length}
          onClick={() => onChoose(selected)}>선택한 후행 일정 검토</Button>
      </DialogFooter>
  </GanttReviewDialog>;
}
