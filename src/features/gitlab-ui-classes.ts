/*
 * Tailwind class strings shared by the Development (GitLab), automation and webhook screens.
 * They replace the global .form-label/.help-text/.error-text/.card-heading/.badge classes and the
 * issues.css form classes (.issue-form-label/-error, .issue-section-empty, .issue-related-section),
 * which stay frozen for the screens that still use them.
 */

/* Same surface as the shadcn Card, for elements that must stay a <section> or <form> (landmarks, closest('section')). */
export const cardSurface = 'min-w-0 rounded-xl border border-border-subtle bg-surface-1 text-fg-primary shadow-xs';
export const cardPadding = 'p-5 max-sm:p-3.5';
export const cardHeading = 'flex flex-wrap items-center justify-between gap-2';
export const cardTitle = 'm-0 flex items-center gap-2 text-lg font-semibold text-fg-primary';

export const fieldLabel = 'flex min-w-0 flex-col gap-1.5 text-sm font-medium text-fg-secondary [&_input]:font-normal [&_select]:font-normal';
export const helpText = 'm-0 text-sm leading-relaxed font-normal text-fg-tertiary';
export const errorText = 'm-0 text-sm text-danger-fg';
export const errorBox = 'm-0 rounded-md border border-danger-border bg-danger-subtle px-3 py-2.5 text-sm leading-relaxed text-danger-fg';
export const hintText = 'm-0 text-sm text-fg-secondary [overflow-wrap:anywhere]';
export const subtlePanel = 'min-w-0 rounded-md border border-border-default bg-layer-1 px-3 py-2.5';

/* Small status pill (was the global .badge). Tone classes add colour. */
export const pill = 'inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-2xs font-medium whitespace-nowrap';
export const pillTone = {
  neutral: 'bg-layer-2 text-fg-secondary',
  ok: 'bg-success-subtle text-success-fg',
  error: 'bg-danger-subtle text-danger-fg',
  warning: 'bg-warning-subtle text-warning-fg',
  info: 'bg-info-subtle text-info-fg',
} as const;

/* Issue detail section chrome (was .issue-related-section and its h3). */
export const relatedSection = 'mt-6 border-t border-border-subtle pt-5';
export const relatedHeading = 'm-0 flex items-center gap-2 text-sm font-semibold text-fg-secondary';
export const sectionEmpty = 'mt-1.5 mb-3 text-xs leading-loose text-fg-tertiary';

/* GitLab activity chrome shared by the Development feed and the issue GitLab section (was gitlab-activity.css). */
export const compactLabel = 'flex min-w-0 flex-col gap-1.5 text-xs font-medium text-fg-tertiary [&_input]:font-normal [&_select]:font-normal';
export const activityActions = 'flex flex-wrap items-center gap-1.5';
export const activityFeedback = 'mb-3 grid gap-1.5 [overflow-wrap:anywhere] [&>p]:m-0 [&>ul]:m-0 [&>ul]:ps-6';
export const activityEditor = 'mb-3 grid min-w-0 gap-2.5 rounded-md border border-border-default bg-layer-1 p-3 [&_h4]:m-0 [&>p]:m-0';
