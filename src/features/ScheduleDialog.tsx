import type { ComponentProps } from 'react';
import { FocusScope } from 'radix-ui/internal';
import { Dialog, DialogContent, DialogPortal } from '@/src/components/ui/dialog';
import { cn } from '@/src/lib/utils';

/* Shared utility classes for the schedule dialogs (paste, row edit, team blocker edit, links, plan shift). */
export const scheduleDialog = {
  content: 'flex w-[940px] max-w-[calc(100%-3rem)] max-h-[92vh] flex-col gap-0 overflow-auto rounded-3xl p-0 leading-[1.55] sm:max-w-[calc(100%-3rem)] max-[700px]:max-w-[calc(100%-1.5rem)]',
  header: 'flex items-start justify-between gap-4 border-b border-border-subtle px-6 py-5 max-[700px]:p-4',
  title: 'flex items-center gap-2 text-xl',
  lead: 'my-2.5 text-base',
  body: 'px-6 py-5 max-[700px]:p-4',
  footer: 'flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-border-subtle px-6 py-5 max-[700px]:p-4',
  footerNote: 'mr-auto text-sm text-fg-secondary max-[700px]:w-full',
  pending: 'my-2.5 flex items-center gap-2 text-brand-fg',
  notice: 'mb-4 rounded-md border px-4 py-3.5 text-base',
  error: 'mb-4 rounded-md border border-danger-border bg-danger-subtle px-4 py-3.5 text-base text-danger-fg',
  warning: 'mb-4 rounded-md border border-warning-border bg-warning-subtle px-4 py-3.5 text-base text-warning-fg',
  success: 'mb-4 rounded-md border border-border-default bg-success-subtle px-4 py-3.5 text-base text-success-fg',
  label: 'mb-2 block text-sm font-semibold',
  checkboxLabel: 'flex items-center gap-2 text-sm',
  help: 'mt-1 mb-0 text-sm text-fg-secondary',
  sectionTitle: 'm-0 text-lg font-semibold',
} as const;

/**
 * Schedule dialogs keep the semantics of the hand-rolled dialogs they replace: aria-modal content over a pointer-blocking
 * backdrop, Tab and programmatic focus trapped inside, the page behind left readable (not aria-hidden) so callers and
 * specs can compare the chart with the review, and no dismissal on an outside click. Escape goes through `onDismiss`,
 * which runs the caller's guarded close (unsaved input, pending requests); IME composition never closes it. Callers
 * decide initial focus with `onOpenAutoFocus` and restore focus themselves.
 *
 * `modal` keeps the old `<dialog>.showModal()` semantics instead: the rest of the page is inert.
 */
export function ScheduleDialog({ onDismiss, modal = false, className, children, ...content }:
  Omit<ComponentProps<typeof DialogContent>, 'showCloseButton' | 'onEscapeKeyDown'> & { onDismiss: () => void; modal?: boolean }) {
  const dialog = <DialogContent showCloseButton={false} onCloseAutoFocus={event => event.preventDefault()}
    onInteractOutside={event => event.preventDefault()}
    onEscapeKeyDown={event => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (event.isComposing) return;
      event.stopPropagation();
      onDismiss();
    }}
    className={cn(scheduleDialog.content, className)} {...content}>{children}</DialogContent>;
  return <Dialog open modal={modal}>
    {/* A modal DialogContent renders its own overlay; Radix renders none for a non-modal one. */}
    {!modal && <DialogPortal><div data-slot="dialog-overlay" aria-hidden="true" className="fixed inset-0 z-[300] bg-backdrop" /></DialogPortal>}
    {modal ? dialog : <FocusScope.Root asChild trapped loop
      onMountAutoFocus={event => event.preventDefault()} onUnmountAutoFocus={event => event.preventDefault()}>{dialog}</FocusScope.Root>}
  </Dialog>;
}
