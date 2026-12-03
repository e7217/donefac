import * as React from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { X } from 'lucide-react';
import { cn } from '@/src/lib/utils';

/*
 * Layering: Dialog overlay/content use z-[300], above the issue detail layer; the global .toast
 * sits at 350 so notices raised from a dialog stay visible; Popover, DropdownMenu and Tooltip use z-[400].
 * DialogContent sets aria-modal="true" and data-slot="dialog-content": Workspace's open-modal
 * detection (Cmd+K, Escape routing, refresh and discard guards) relies on both.
 */
function Dialog(props: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props}/>;
}

function DialogTrigger(props: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props}/>;
}

function DialogPortal(props: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props}/>;
}

function DialogClose(props: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props}/>;
}

function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return <DialogPrimitive.Overlay data-slot="dialog-overlay" className={cn('fixed inset-0 z-[300] bg-backdrop backdrop-blur-xs', className)} {...props}/>;
}

/**
 * `showCloseButton={false}` lets a screen keep its own labelled close button
 * ('업무 연결 닫기', '프로젝트 이동 닫기', …); `closeLabel` names the built-in one.
 */
function DialogContent({ className, children, showCloseButton = true, closeLabel = '닫기', ...props }:
  React.ComponentProps<typeof DialogPrimitive.Content> & { showCloseButton?: boolean; closeLabel?: string }) {
  return (
    <DialogPortal>
      <DialogOverlay/>
      <DialogPrimitive.Content
        data-slot="dialog-content"
        aria-modal="true"
        className={cn(
          'fixed top-1/2 left-1/2 z-[300] grid max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto',
          'rounded-2xl border border-border-subtle bg-surface-1 p-6 text-base text-fg-primary shadow-lg outline-none sm:max-w-lg',
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" aria-label={closeLabel}
            className="absolute top-4 right-4 inline-flex size-7 items-center justify-center rounded-md text-fg-tertiary transition-colors outline-none hover:bg-layer-1-hover hover:text-fg-primary focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none">
            <X className="size-4" aria-hidden="true"/>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="dialog-header" className={cn('flex flex-col gap-1.5 pr-8 text-left', className)} {...props}/>;
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="dialog-footer" className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)} {...props}/>;
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="dialog-title" className={cn('m-0 text-lg leading-snug font-semibold text-fg-primary', className)} {...props}/>;
}

function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description data-slot="dialog-description" className={cn('m-0 text-sm leading-relaxed text-fg-tertiary', className)} {...props}/>;
}

export { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogOverlay, DialogPortal, DialogTitle, DialogTrigger };
