'use client';

import { CircleHelp } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/src/components/ui/popover';

export const GANTT_BAR_HELP = '막대 가운데는 이동, 양 끝은 기간 조정 · 핸들은 ← → 키로도 조정';
export const GANTT_DATE_PASTE_HELP = '날짜 칸에 YYYY-MM-DD를 붙여넣으세요. 시작일 칸은 시작일·종료일 두 열을 받을 수 있습니다. 한 행은 초안으로 입력하고, 여러 행은 화면 순서대로 검토합니다. 초안은 새로고침해도 남으며 Enter로 저장하고 Esc로 취소합니다.';
export const GANTT_MANUAL_PLAN_HELP = '수기 계획에서는 의존성을 연결해도 날짜가 자동으로 바뀌지 않습니다.';

/** Usage notes that used to sit above the chart as always-on paragraphs. */
export function GanttHelp({ maxDays }: { maxDays: number }) {
  const items = [
    ['막대 편집', GANTT_BAR_HELP],
    ['날짜 붙여넣기', GANTT_DATE_PASTE_HELP],
    ['선후행 연결', GANTT_MANUAL_PLAN_HELP],
    ['표시 범위', `최대 ${maxDays}일 표시 · 범위 밖 기록은 행의 날짜로 이동하세요.`],
  ] as const;
  return <Popover>
    <PopoverTrigger asChild>
      <Button type="button" variant="ghost" size="icon" aria-label="간트 도움말" title="간트 도움말"><CircleHelp size={17} aria-hidden="true" /></Button>
    </PopoverTrigger>
    <PopoverContent align="end" collisionPadding={16} aria-label="간트 도움말" className="w-[min(24rem,calc(100vw-2rem))] p-3">
      <dl className="m-0 grid gap-2.5 text-xs leading-relaxed">
        {items.map(([term, text]) => <div key={term}>
          <dt className="font-semibold text-fg-primary">{term}</dt>
          <dd className="m-0 text-fg-secondary">{text}</dd>
        </div>)}
      </dl>
    </PopoverContent>
  </Popover>;
}
