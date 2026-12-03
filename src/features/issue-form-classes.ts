/*
 * Tailwind class strings for the issue detail/create forms. They replace the issues.css form
 * classes (.issue-form-label/-grid/-error, .issue-section-empty, .issue-related-section), which
 * stay frozen there for the screens that still use them.
 */
export const issueFormLabel = 'flex min-w-0 flex-col gap-1.5 text-xs font-medium text-fg-tertiary';
export const issueFormGrid = 'grid grid-cols-2 gap-4 max-[700px]:gap-3';
export const issueFormError = 'rounded-md border border-danger-border bg-danger-subtle px-3 py-2.5 text-sm leading-relaxed text-danger-fg';
export const issueSectionEmpty = 'mt-1.5 mb-3 text-xs leading-loose text-fg-tertiary';
export const issueRelatedSection = 'mt-6 border-t border-border-subtle pt-5';
export const issueRelatedHeading = 'm-0 mb-3 flex items-center gap-2 text-sm font-semibold text-fg-secondary';
export const issueHeadingCount = 'text-2xs font-normal text-fg-tertiary';

/* Sectioned dialog layout (header / fields / footer), matching the former .issue-create-modal chrome. */
export const issueDialogContent = 'max-h-[90vh] w-[600px] max-w-[calc(100%-2rem)] gap-0 p-0 sm:max-w-[600px]';
export const issueDialogHeader = 'flex items-start justify-between gap-4 border-b border-border-subtle px-7 pt-6 pb-4.5 max-[700px]:p-5';
export const issueDialogTitle = 'm-0 mt-2 text-2xl font-semibold tracking-[-.5px]';
export const issueDialogBody = 'flex flex-col gap-4 px-7 py-5.5 max-[700px]:p-5';
export const issueDialogFooter = 'flex items-center justify-end gap-2 border-t border-border-subtle px-7 py-4.5 max-[700px]:flex-wrap max-[700px]:px-5 max-[700px]:py-4';
export const issueWarningBox = 'flex items-start justify-between gap-2 rounded-md border border-warning-border bg-warning-subtle px-2.5 py-2 text-sm leading-normal text-warning-fg';
