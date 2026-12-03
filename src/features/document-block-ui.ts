/* Tailwind class sets shared by the document embed blocks (reference/issue choosers, label and child list settings). */

/* Reference chooser (DocumentBlocks) and issue block chooser (DocumentIssueList) dialogs. */
export const referenceChooserClass = 'flex max-h-[80vh] w-[540px] max-w-[calc(100%-40px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[540px]';
export const referenceChooserHeaderClass = 'flex items-start justify-between gap-4 p-5 max-[700px]:p-4';
export const referenceChooserTitleClass = 'm-0 mb-1.5 text-xl font-semibold text-fg-primary';
export const referenceChooserDescriptionClass = 'text-xs leading-relaxed';

/* Checkboxes inside TipTap node views: a click on the check icon must land on the button itself,
   otherwise ProseMirror treats it as a click on the node. */
export const nodeViewCheckboxClass = '[&_svg]:pointer-events-none';

/* Inline settings forms of the label list and child list blocks. */
export const blockSettingsClass = 'grid gap-2.5 border-y border-border-subtle p-[11px] max-[440px]:px-2';
export const blockFieldsClass = 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,135px),1fr))] gap-2';
export const blockFieldClass = 'grid min-w-0 gap-1 text-sm text-fg-secondary';
export const blockCheckboxesClass = 'flex flex-wrap items-center gap-x-2.5 gap-y-1';
export const blockCheckboxLabelClass = 'flex min-h-[26px] items-center gap-1.5 text-sm text-fg-secondary';
export const blockSettingsActionsClass = 'flex justify-end gap-1.5 max-[440px]:flex-wrap';
export const blockSettingsErrorClass = 'm-0! text-sm leading-normal text-danger-fg';

/* Team template dialogs (DocumentTemplatesManager, IssueLinkedDocumentCreate) and the template picker. */
export const templateDialogClass = 'block max-h-[calc(100dvh-28px)] w-[min(510px,calc(100vw-28px))] max-w-none gap-0 overflow-y-auto rounded-3xl border-border-default p-[22px] sm:max-w-none max-[480px]:p-4';
export const templateDialogHeaderClass = 'flex items-start justify-between gap-3';
export const templateDialogTitleClass = 'm-0 text-2xl font-semibold';
export const templateDialogTextClass = 'my-1.5 text-sm text-fg-secondary [overflow-wrap:anywhere]';
export const templateFieldLabelClass = 'flex flex-col gap-2 text-xs font-medium text-fg-secondary';
export const templateActionsClass = 'flex flex-wrap items-center gap-2';
export const templateStatusClass = 'my-2.5 flex flex-wrap items-center gap-2 text-sm text-fg-tertiary';
