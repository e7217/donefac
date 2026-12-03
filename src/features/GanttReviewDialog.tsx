import type { ComponentProps } from 'react';
import { FocusScope } from 'radix-ui/internal';
import { Dialog, DialogContent, DialogPortal } from '@/src/components/ui/dialog';

/* Shared utility classes for the Gantt review dialogs (schedule preview, successor and team follow-up review). */
export const previewDialog = {
  content: 'block max-h-[90vh] w-[730px] max-w-[calc(100%-2rem)] gap-0 overflow-auto p-0 sm:max-w-[calc(100%-2rem)] max-[700px]:max-w-[calc(100%-1.875rem)]',
  header: 'flex items-start justify-between gap-4 border-b border-border-subtle px-7 pt-6 pb-4.5 max-[700px]:p-5',
  eyebrow: 'text-xs font-bold tracking-[1.9px] text-fg-tertiary max-[700px]:tracking-[1.3px]',
  title: 'mt-2 text-2xl tracking-[-.5px]',
  lead: 'mt-2 mb-0 text-sm text-fg-tertiary',
  warnings: 'mx-6 my-4.5 flex items-start gap-2 rounded-md border border-warning-border bg-warning-subtle p-3 text-sm leading-[1.7] text-warning-fg [&_p]:mt-1.5 [&_p]:mb-0 [&>svg]:shrink-0',
  error: 'mx-6 my-4 rounded-md border border-danger-border bg-danger-subtle px-3 py-2.5 text-sm leading-[1.65] text-danger-fg',
  note: 'mx-6 my-2 text-xs text-fg-tertiary',
  tableWrap: 'max-h-[45vh] overflow-auto px-6 pt-1.5 pb-6 max-[700px]:px-3',
  table: 'text-left text-xs',
  head: 'h-auto px-2 py-3 font-normal text-xs text-fg-tertiary',
  row: 'hover:bg-transparent',
  cell: 'px-2 py-3.5 align-middle text-xs leading-[1.8] text-fg-tertiary',
  issueCell: 'w-[44%] [&>strong]:block [&>strong]:max-w-[250px] [&>strong]:truncate [&>strong]:text-xs [&>strong]:font-medium [&>strong]:text-fg-secondary max-[700px]:[&>strong]:max-w-[130px] [&>small]:block',
  newDates: 'gantt-new-dates text-success-fg',
  empty: 'flex flex-col items-center justify-center gap-2.5 px-5 py-16 text-center text-fg-tertiary',
  footer: 'flex items-center justify-end gap-2 border-t border-border-subtle px-7 py-4.5 max-[700px]:flex-wrap max-[700px]:px-5 max-[700px]:py-4',
  footerNote: 'mr-auto text-xs text-fg-tertiary max-[700px]:w-full',
} as const;

/**
 * Review dialogs for schedule changes. They stay non-modal for Radix (no aria-hidden on the page) because the
 * dialogs they replace left the chart readable while open, and callers compare chart drafts with the review.
 * A full-screen backdrop still blocks pointer input, aria-modal stays on the content, outside clicks never close
 * it, and the caller restores focus. Escape and other dismissals go through `onDismiss`.
 *
 * A non-modal Radix dialog does not trap focus, so a trapped, looping FocusScope keeps Tab and programmatic focus
 * inside the review the way the hand-rolled traps it replaced did. Radix's scope stack pauses it while a nested
 * dialog or popover above it is open. It never moves focus itself: the caller's `onOpenAutoFocus` still decides.
 * `modal` restores the old `showModal()` semantics (the rest of the page, including a review under it, is inert).
 */
export function GanttReviewDialog({ onDismiss, modal = false, children, ...content }:
  Omit<ComponentProps<typeof DialogContent>, 'showCloseButton'> & { onDismiss: () => void; modal?: boolean }) {
  const dialog = <DialogContent showCloseButton={false} onCloseAutoFocus={event => event.preventDefault()}
    onInteractOutside={event => event.preventDefault()} {...content}>{children}</DialogContent>;
  return <Dialog open modal={modal} onOpenChange={open => { if (!open) onDismiss(); }}>
    {/* A modal DialogContent renders its own overlay; Radix renders none for a non-modal one. */}
    {!modal && <DialogPortal><div data-slot="dialog-overlay" aria-hidden="true" className="fixed inset-0 z-[300] bg-backdrop backdrop-blur-xs" /></DialogPortal>}
    {modal ? dialog : <FocusScope.Root asChild trapped loop
      onMountAutoFocus={event => event.preventDefault()} onUnmountAutoFocus={event => event.preventDefault()}>{dialog}</FocusScope.Root>}
  </Dialog>;
}
