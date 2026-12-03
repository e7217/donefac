import * as React from 'react';
import { Dialog as SheetPrimitive } from 'radix-ui';
import { X } from 'lucide-react';
import { cn } from '@/src/lib/utils';

/* Off-canvas panel on the Radix dialog (the mobile sidebar). Same z-[300] layer as Dialog. */
function Sheet(props: React.ComponentProps<typeof SheetPrimitive.Root>) {
  return <SheetPrimitive.Root data-slot="sheet" {...props}/>;
}

function SheetTrigger(props: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props}/>;
}

function SheetClose(props: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props}/>;
}

function SheetPortal(props: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props}/>;
}

function SheetOverlay({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return <SheetPrimitive.Overlay data-slot="sheet-overlay" className={cn('fixed inset-0 z-[300] bg-backdrop', className)} {...props}/>;
}

const sheetSides = {
  left: 'inset-y-0 left-0 h-full w-3/4 border-r sm:max-w-sm',
  right: 'inset-y-0 right-0 h-full w-3/4 border-l sm:max-w-sm',
  top: 'inset-x-0 top-0 h-auto border-b',
  bottom: 'inset-x-0 bottom-0 h-auto border-t',
} as const;

function SheetContent({ className, children, side = 'right', showCloseButton = true, closeLabel = '닫기', ...props }:
  React.ComponentProps<typeof SheetPrimitive.Content> & { side?: keyof typeof sheetSides; showCloseButton?: boolean; closeLabel?: string }) {
  return (
    <SheetPortal>
      <SheetOverlay/>
      <SheetPrimitive.Content
        data-slot="sheet-content"
        className={cn('fixed z-[300] flex flex-col gap-4 border-border-subtle bg-surface-1 text-fg-primary shadow-lg outline-none', sheetSides[side], className)}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close data-slot="sheet-close" aria-label={closeLabel}
            className="absolute top-4 right-4 inline-flex size-7 items-center justify-center rounded-md text-fg-tertiary transition-colors outline-none hover:bg-layer-1-hover hover:text-fg-primary focus-visible:ring-3 focus-visible:ring-ring">
            <X className="size-4" aria-hidden="true"/>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPortal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sheet-header" className={cn('flex flex-col gap-1.5 p-4', className)} {...props}/>;
}

function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sheet-footer" className={cn('mt-auto flex flex-col gap-2 p-4', className)} {...props}/>;
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return <SheetPrimitive.Title data-slot="sheet-title" className={cn('m-0 text-md font-semibold text-fg-primary', className)} {...props}/>;
}

function SheetDescription({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return <SheetPrimitive.Description data-slot="sheet-description" className={cn('m-0 text-sm text-fg-tertiary', className)} {...props}/>;
}

export { Sheet, SheetTrigger, SheetClose, SheetContent, SheetHeader, SheetFooter, SheetTitle, SheetDescription };
