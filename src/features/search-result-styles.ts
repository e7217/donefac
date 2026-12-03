/*
 * Shared result-row styles for the search page, the favorites page and the quick search dialog
 * (replacing workspace-search.css). Rows are full-width buttons inside a bordered list.
 */
export const searchResultList = 'm-0 list-none p-0 [&>li]:border-t [&>li]:border-border-subtle';
export const searchResultButton = 'grid w-full min-w-0 grid-cols-[18px_minmax(0,1fr)_16px] items-start gap-2.5 border-0 bg-transparent px-4 py-3 text-start text-brand-fg outline-none hover:bg-layer-1-hover focus-visible:bg-layer-1-hover focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset max-[520px]:px-3';
export const searchResultContent = 'grid min-w-0 gap-1 [overflow-wrap:anywhere]';
export const searchResultTitle = 'flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-md leading-[1.4] text-fg-primary';
export const searchIssueKey = 'text-sm font-semibold text-brand-fg';
export const searchResultPath = 'text-sm leading-[1.55] text-fg-tertiary';
export const searchResultExcerpt = 'text-sm leading-[1.55] text-fg-secondary';
export const searchResultLabels = 'mt-0.5 flex min-w-0 flex-wrap gap-1';
export const searchResultLabel = 'max-w-full min-w-0 rounded-sm bg-layer-1 px-1.5 py-0.5 text-xs text-fg-secondary [overflow-wrap:anywhere]';
export const searchResultArrow = 'self-center text-fg-tertiary';
export const searchResultsHeading = 'flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1.5 px-4 py-3.5 max-[520px]:px-3';
export const searchResultsTitle = 'm-0 scroll-mt-6 rounded-xs text-lg text-fg-primary outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2';
