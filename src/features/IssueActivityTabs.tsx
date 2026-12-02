'use client';

import { useState, type ReactNode } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/src/components/ui/tabs';

export type IssueActivityTab = 'comments' | 'history' | 'worklogs' | 'reservations' | 'source';

const TABS: readonly { value: IssueActivityTab; label: string }[] = [
  { value: 'comments', label: '댓글' },
  { value: 'history', label: '변경 이력' },
  { value: 'worklogs', label: '작업 시간' },
  { value: 'reservations', label: '시간 배정' },
  { value: 'source', label: '원본 기록' },
];

const isActivityTab = (value: string): value is IssueActivityTab => TABS.some(tab => tab.value === value);

/**
 * The activity area under the issue body. A tab mounts when first opened and stays mounted
 * while hidden, so comment, worklog and reservation drafts survive switching tabs.
 */
export function IssueActivityTabs({ value, onChange, panels }: {
  value: IssueActivityTab;
  onChange(tab: IssueActivityTab): void;
  panels: Record<IssueActivityTab, ReactNode>;
}) {
  const [opened, setOpened] = useState<ReadonlySet<IssueActivityTab>>(() => new Set([value]));
  if (!opened.has(value)) setOpened(new Set([...opened, value]));
  return <Tabs value={value} onValueChange={next => { if (isActivityTab(next)) onChange(next); }} className="mt-8 gap-4">
    <TabsList aria-label="활동" className="flex w-full flex-wrap justify-start">
      {TABS.map(tab => <TabsTrigger key={tab.value} value={tab.value}>{tab.label}</TabsTrigger>)}
    </TabsList>
    {TABS.map(tab => <TabsContent key={tab.value} value={tab.value} forceMount className="min-w-0">
      {opened.has(tab.value) && panels[tab.value]}
    </TabsContent>)}
  </Tabs>;
}
