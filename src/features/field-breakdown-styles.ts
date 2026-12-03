/* Tailwind class sets shared by the field breakdown report and its saved presets (they replace field-breakdown.css). */
export const FIELD_BREAKDOWN_CARD = 'min-w-0 rounded-2xl border border-border-subtle bg-surface-1 text-fg-primary';
export const FIELD_BREAKDOWN_H2 = 'm-0 flex items-center gap-[9px] text-lg font-semibold';
export const FIELD_BREAKDOWN_H3 = 'm-0 text-md font-semibold';
const NOTICE = 'm-0 rounded-lg px-3.5 py-3 text-base';
export const FIELD_BREAKDOWN_INFO = `${NOTICE} bg-brand-subtle text-fg-secondary`;
export const FIELD_BREAKDOWN_ERROR = `${NOTICE} bg-danger-subtle text-danger-fg`;
export const FIELD_BREAKDOWN_STALE = `${NOTICE} border border-warning-border bg-warning-subtle text-warning-fg`;
