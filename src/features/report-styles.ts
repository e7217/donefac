/* Tailwind class sets shared by the report tabs (Reports, status duration, worklogs, field breakdown, blockers, decisions)
   and the report meeting draft dialog. They replace the old reports.css descendant rules. */

/** Outer padding of a report page. */
export const REPORT_PAGE = 'mx-auto max-w-[1600px] px-9 pt-8 pb-12 text-base leading-[1.55] text-fg-primary max-[680px]:px-[17px] max-[680px]:pt-[25px] max-[680px]:pb-10';
/** A titled report card (`.card` surface). */
export const REPORT_CARD = 'min-w-0 rounded-xl border border-border-subtle bg-surface-1 text-fg-primary shadow-xs';
export const REPORT_H2 = 'm-0 text-lg leading-[1.4]';
export const REPORT_ERROR = 'my-4 rounded-lg border border-danger-border bg-danger-subtle px-4 py-[0.8rem] text-base text-danger-fg';
export const REPORT_PAGINATION = 'mt-[0.7rem] flex items-center gap-2 text-sm [&>span]:mr-auto';
export const REPORT_NO_ROWS = 'p-[0.8rem] text-center text-base text-fg-secondary';
export const REPORT_STATUS = 'inline-flex items-center gap-[0.35rem] whitespace-nowrap';
/** The 9px category swatch before a status or legend label; its color comes from data. */
export const REPORT_SWATCH = 'inline-block size-[9px] shrink-0 rounded-xs';
export const REPORT_ISSUE_LINK = 'flex flex-col items-start gap-1 text-left text-base text-brand-fg hover:underline [&_span]:text-fg-primary';
export const REPORT_MISSING_ISSUE = 'flex flex-col gap-1 text-fg-tertiary [&_small]:text-sm';
/** Report table cells: the header row and body cells of the drilldown, daily, status duration and worklog tables. */
export const REPORT_TABLE = 'text-base';
export const REPORT_TH = 'h-auto border-b border-border-strong px-[0.65rem] py-[0.8rem] text-left text-sm font-semibold whitespace-nowrap text-fg-secondary';
export const REPORT_TD = 'min-w-[85px] px-[0.65rem] py-[0.9rem] align-top first:min-w-[210px] [&>small]:block [&>small]:text-sm [&>small]:text-warning-fg';
export const REPORT_ROW = 'hover:bg-transparent';
