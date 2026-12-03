import { cn } from '@/src/lib/utils';
import { cardSurface } from './gitlab-ui-classes';

/*
 * Tailwind class strings for the rule screens that share one layout: GitLab state automation
 * (AutomationSettings) and status-based assignment rules (IssueAssignmentRules). They replace
 * automation-settings.css and issue-assignment-rules.css. The marker classes the browser specs
 * select on (.automation-rule-card, .automation-preview-outcome) stay on the elements without CSS.
 */
export const ruleUi = {
  card: cn(cardSurface, 'p-6 text-base leading-normal max-sm:p-4'),
  header: 'mb-4 flex items-start justify-between gap-4 max-[1000px]:flex-col',
  title: 'm-0 flex items-center gap-2.5 text-lg leading-snug font-semibold',
  lead: 'm-0 mt-2 text-base text-fg-tertiary',
  headerActions: 'flex shrink-0 gap-2 max-[1000px]:flex-wrap',
  policy: 'my-3.5 text-base leading-relaxed text-fg-secondary',
  notice: 'my-4 rounded-lg border border-border-default bg-layer-1 px-4 py-3 text-base leading-relaxed text-fg-secondary',
  error: 'my-4 rounded-lg border border-danger-border bg-danger-subtle px-4 py-3 text-base leading-relaxed text-danger-fg',
  list: 'my-5 grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3 max-sm:grid-cols-1',
  ruleCard: 'flex h-auto min-w-0 cursor-pointer flex-col items-start gap-1.5 rounded-lg border border-border-default bg-layer-1 p-4 text-left text-fg-primary transition-colors hover:border-border-strong',
  /* Overrides the Button base (32px, nowrap, centred) so a rule card can be a full-height Button. */
  ruleCardButton: 'font-normal whitespace-normal justify-start hover:bg-layer-1 hover:text-fg-primary',
  ruleCardSelected: 'border-brand bg-selected ring-1 ring-brand/10 hover:border-brand',
  ruleName: 'text-md font-semibold [overflow-wrap:anywhere]',
  ruleLine: 'max-w-full text-sm [overflow-wrap:anywhere]',
  ruleMeta: 'text-xs text-fg-tertiary',
  state: 'self-start rounded-3xl px-2 py-0.5 text-xs',
  stateOn: 'bg-success-subtle text-success-fg',
  stateOff: 'bg-layer-2 text-fg-secondary',
  empty: 'col-span-full m-0 rounded-md border border-dashed border-border-default bg-layer-1 p-4.5 text-base text-fg-tertiary',
  editor: 'my-5 overflow-hidden rounded-xl border border-border-default',
  editorHeading: 'flex items-center justify-between gap-4 border-b border-border-subtle bg-layer-1 px-5 py-4 max-sm:p-4',
  editorTitle: 'm-0 text-md font-semibold [overflow-wrap:anywhere]',
  editorBody: 'p-5 max-sm:p-4',
  fieldset: 'm-0 min-w-0 border-0 p-0 disabled:opacity-75',
  grid: 'grid grid-cols-2 gap-x-5 gap-y-4 max-[1000px]:grid-cols-1',
  label: 'flex min-w-0 flex-col gap-2 text-sm font-semibold text-fg-secondary [&>small]:text-xs [&>small]:leading-relaxed [&>small]:font-normal [&>small]:text-fg-tertiary [&_input]:font-normal [&_select]:font-normal',
  wide: 'col-span-full',
  checkGroup: 'flex flex-wrap gap-x-4.5 gap-y-2.5 border-b border-border-subtle py-4 [&>p]:m-0 [&>p]:text-base [&>p]:text-fg-tertiary',
  checkGroupTitle: 'basis-full text-sm font-semibold text-fg-secondary',
  checkLabel: 'flex items-center gap-2 text-sm text-fg-secondary [&>small]:text-xs [&>small]:text-warning-fg',
  enable: 'mt-4 flex items-center gap-2 text-base font-semibold text-fg-secondary',
  actions: 'mt-5 flex flex-wrap items-center justify-end gap-2.5',
  preview: 'border-t border-border-subtle bg-layer-1 p-5 max-sm:p-4',
  previewTitle: 'm-0 mb-2 flex items-center gap-2 text-base font-semibold',
  previewLead: 'mt-1.5 mb-4 text-base text-fg-tertiary',
  previewIssues: 'my-4 max-h-60 overflow-auto rounded-md border border-border-default p-2',
  previewIssue: 'flex items-start gap-2.5 px-1.5 py-2 text-sm leading-relaxed text-fg-secondary [&>button]:mt-0.5',
  previewResult: 'mt-5 border-t border-border-subtle pt-4 text-base [&>strong]:font-semibold',
  outcome: 'my-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border-default bg-surface-1 p-3 [&>p]:m-0 [&>p]:basis-full [&>p]:leading-relaxed [&>strong]:font-semibold',
  outcomeDetail: 'text-sm text-fg-tertiary',
  meta: 'm-0 border-t border-border-subtle px-5 py-4 text-xs text-fg-tertiary [overflow-wrap:anywhere]',
  runs: 'mt-6 border-t border-border-subtle pt-5',
  runsHeading: 'mb-4 flex items-center justify-between gap-4 max-sm:flex-col max-sm:items-start',
  runsTitle: 'm-0 text-md font-semibold',
  runsNote: 'text-xs text-fg-tertiary',
  table: 'min-w-[800px]',
  th: 'h-auto bg-layer-1 px-3 py-2.5 text-sm font-semibold text-fg-secondary',
  td: 'max-w-[280px] px-3 py-3 align-top leading-relaxed text-fg-secondary [overflow-wrap:anywhere] [&_small]:mt-1 [&_small]:block [&_small]:text-xs [&_small]:text-fg-tertiary [&>span:not([data-outcome])]:mt-1 [&>span:not([data-outcome])]:block [&>span:not([data-outcome])]:text-xs [&>span:not([data-outcome])]:text-fg-tertiary',
  issueLink: 'h-auto p-0 text-base font-semibold text-brand-fg',
} as const;

const outcomeTone: Record<string, string> = {
  changed: 'bg-success-subtle text-success-fg',
  blocked: 'bg-danger-subtle text-danger-fg',
  ignored: 'bg-layer-1 text-fg-tertiary',
};
/* Outcome pill: changed/blocked/ignored have their own tone, everything else is neutral. */
export const outcomePill = (outcome: string) =>
  cn('inline-block rounded-sm px-2 py-0.5 text-xs whitespace-nowrap', outcomeTone[outcome] ?? 'bg-layer-2 text-fg-secondary');
