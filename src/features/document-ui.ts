/*
 * Shared Tailwind class sets for the document chrome (editor toolbar, notices and dialogs).
 * They sit on top of src/components/ui Button/NativeSelect, so every document screen keeps the same
 * dense toolbar metrics without feature CSS.
 */

/** Ghost icon button in the editor toolbar. `data-active="true"` marks the current format. */
export const docsToolbarButtonClass = 'text-fg-tertiary hover:text-brand-fg data-[active=true]:bg-selected data-[active=true]:text-brand-fg';

/** Text action in the editor toolbar (selection comment, follow-up, block order, table paste …). */
export const docsToolbarActionClass = 'h-auto min-h-8 max-w-full whitespace-normal px-2 py-1 text-left text-xs';

/** Underlined text action inside a warning notice (conflict, recovery, history hint). */
export const docsNoticeActionClass = 'h-auto gap-1 rounded-xs px-0 py-0.5 text-xs font-normal text-warning-fg underline hover:no-underline';

/**
 * Document dialogs (tree move/copy/order, table paste, export/import): a header, a scrolling body and a
 * footer. Put docsDialogFrameClass on the element that holds the three parts (the content or its form).
 */
export const docsDialogClass = 'flex max-h-[88dvh] w-[min(570px,calc(100%-24px))] max-w-none flex-col gap-0 overflow-hidden rounded-3xl p-0 sm:max-w-none';
export const docsDialogFrameClass = 'flex min-h-0 flex-1 flex-col';
export const docsDialogHeaderClass = 'flex shrink-0 flex-row items-center justify-between gap-2 border-b border-border-subtle px-[clamp(12px,4vw,22px)] py-3';
export const docsDialogTitleClass = 'text-xl leading-snug';
export const docsDialogBodyClass = 'min-h-0 flex-1 overflow-auto overscroll-contain px-[clamp(12px,4vw,22px)] py-3.5 text-base';
export const docsDialogFooterClass = 'flex shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-t border-border-subtle px-[clamp(12px,4vw,22px)] py-3';

/** Stacked form label (label text above the control). */
export const docsFieldLabelClass = 'flex min-w-0 flex-col gap-2 text-xs font-medium text-fg-tertiary';

/** Textarea look for CommentMentionInput, which renders its own <textarea> and takes a className. */
export const docsTextareaClass = 'block min-h-16 w-full min-w-0 resize-y rounded-md border border-input bg-surface-1 px-2.5 py-1.5 text-sm text-fg-primary outline-none transition-colors placeholder:text-fg-placeholder focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-55';

/** 44px touch targets on phones (matches the old max-width:560px rules). */
export const docsTouchTargetClass = 'max-[560px]:min-h-11 max-[560px]:min-w-11';

/** Frame of the decision-link and selection-comment dialogs; their inner layout lives in document-decision-link.css. */
export const decisionLinkDialogClass = 'document-decision-link-dialog block max-h-[calc(100dvh-24px)] w-[min(560px,calc(100%-24px))] max-w-none gap-0 overflow-auto rounded-2xl border-input p-0 sm:max-w-none';

/**
 * Radix closes a dialog on Escape in the capture phase, before the focused control sees the key.
 * Keep the dialog open while an IME composes or an inline listbox (comment mentions) is open,
 * matching the native <dialog> cancel that only fired when the key was not handled inside.
 */
export function keepEscapeInside(event: KeyboardEvent) {
  const target = event.target;
  if (event.isComposing || event.keyCode === 229
    || (target instanceof Element && target.closest('[aria-haspopup="listbox"][aria-controls]'))) event.preventDefault();
}

/** Frame of the Markdown ZIP export and import dialogs; their inner layout lives in document-offline-export.css. */
export const docsZipDialogClass = 'document-offline-export block max-h-[calc(100dvh-28px)] w-[min(460px,calc(100vw-28px))] max-w-none gap-0 overflow-auto rounded-3xl border-input p-[22px] sm:max-w-none max-[480px]:p-[15px]';
/** Phone sizing for controls inside the ZIP dialogs (44px targets, 16px text to avoid zoom). */
export const docsZipControlClass = 'max-[480px]:h-11 max-[480px]:text-lg';
