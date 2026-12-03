import { cn } from '@/src/lib/utils';

/* Shared utility classes for the project and cross-project workload panels, the capacity editor and the overload list. */
export const workloadStyles = {
  panel: 'my-3.5 block min-w-0 gap-0 p-[clamp(12px,2vw,18px)]',
  heading: 'flex flex-wrap items-center justify-between gap-x-3 gap-y-2',
  title: 'm-0 flex items-center gap-1.5 text-lg font-semibold [&>svg]:text-brand-fg',
  lead: 'mt-1 mb-0 text-sm leading-normal text-fg-tertiary',
  actions: 'flex flex-wrap items-center gap-1.5',
  sectionHeading: 'flex flex-wrap items-center justify-between gap-x-3 gap-y-2 [&_h3]:m-0 [&_h3]:text-base [&_h3]:font-semibold [&_h4]:m-0 [&_h4]:text-base [&_h4]:font-semibold',
  empty: 'mt-1 mb-0 text-sm leading-normal text-fg-tertiary',
  error: 'mt-2 mb-0 rounded-sm bg-danger-subtle p-2 text-sm text-danger-fg [overflow-wrap:anywhere]',
  box: 'mt-3 rounded-md border border-border-subtle p-3',
  summary: 'mt-3.5 mb-2 grid grid-cols-4 gap-px overflow-hidden rounded-md border border-border-subtle bg-border-subtle max-[600px]:grid-cols-2 [&>div]:flex [&>div]:min-w-0 [&>div]:flex-col [&>div]:gap-0.5 [&>div]:bg-layer-1 [&>div]:px-3 [&>div]:py-2 [&_small]:text-xs [&_small]:text-fg-tertiary [&_strong]:text-lg [&_strong]:tabular-nums [&_strong]:[overflow-wrap:anywhere]',
  summaryAlert: 'bg-danger-subtle! text-danger-fg',
  period: 'my-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 [&>small]:text-xs [&>small]:text-fg-tertiary',
  periodControls: 'flex items-center gap-1',
  periodDate: 'w-[138px]',
  items: 'mt-1.5 mb-0 list-none p-0 [&>li]:flex [&>li]:flex-wrap [&>li]:items-center [&>li]:justify-between [&>li]:gap-x-2 [&>li]:gap-y-1 [&>li]:border-t [&>li]:border-border-subtle [&>li]:py-1.5 [&>li>span]:text-xs [&>li>span]:text-fg-tertiary',
  pageActions: 'mt-1.5 flex flex-wrap items-center justify-end gap-x-3 gap-y-2 [&>span]:mr-auto [&>span]:text-xs [&>span]:text-fg-tertiary',
  label: 'flex min-w-0 flex-col gap-1 text-sm text-fg-tertiary',
  checkboxLabel: 'inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-xs text-fg-tertiary [overflow-wrap:anywhere]',
  choices: 'flex flex-wrap gap-x-3 gap-y-1',
} as const;

/* Detail of a selected cell; it takes focus when chosen from the overload list. */
export const detailBox = cn(workloadStyles.box, 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand');
