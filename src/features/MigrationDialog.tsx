'use client';

import type { ReactNode, Ref, RefObject } from 'react';
import { Dialog, DialogContent } from '@/src/components/ui/dialog';
import { cn } from '@/src/lib/utils';

/**
 * Modal shell for the migration review dialogs (original records, converted content, identity suggestions).
 * The dialog is mounted by its parent and closes through `onClose`; Escape closes it as the native
 * <dialog> cancel did; an outside click does not close it (like the native modal) unless `dismissOnOutside`.
 * Focus moves to `initialFocus` on open and back to the opener on close.
 */
export function MigrationDialog({ opener, initialFocus, onClose, described = false, dismissOnOutside = false, busy, contentRef, className, children }: {
  opener: HTMLElement;
  initialFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  described?: boolean;
  dismissOnOutside?: boolean;
  busy?: boolean;
  contentRef?: Ref<HTMLDivElement>;
  className?: string;
  children: ReactNode;
}) {
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent ref={contentRef} showCloseButton={false} aria-busy={busy}
      {...(described ? {} : { 'aria-describedby': undefined })}
      className={cn('migration-original-dialog block w-full gap-0 p-4 sm:max-w-3xl', className)}
      onOpenAutoFocus={event => { event.preventDefault(); initialFocus.current?.focus({ preventScroll: true }); }}
      onCloseAutoFocus={event => { event.preventDefault(); if (opener.isConnected) opener.focus({ preventScroll: true }); }}
      onInteractOutside={event => { if (!dismissOnOutside) event.preventDefault(); }}>
      {children}
    </DialogContent>
  </Dialog>;
}

export const migrationDialogHeading = 'flex items-start justify-between gap-3 [&>div]:min-w-0 [&>div]:[overflow-wrap:anywhere]';
