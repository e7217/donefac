import * as React from 'react';
import { Toggle as TogglePrimitive } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/src/lib/utils';

/* aria-pressed buttons (filters, segments). ToggleGroup type=single is not provided on purpose:
   it switches to role=radio and breaks getByRole('button', { pressed }). */
const toggleVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium text-fg-secondary transition-colors outline-none hover:bg-layer-1-hover hover:text-fg-primary focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-55 data-[state=on]:bg-selected data-[state=on]:text-brand-fg [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-transparent',
        outline: 'border border-input bg-surface-1 hover:border-border-strong data-[state=on]:border-brand-border',
      },
      size: {
        default: 'h-8 min-w-8 px-2.5 text-sm',
        sm: 'h-7 min-w-7 px-2 text-xs',
        lg: 'h-9 min-w-9 px-3 text-base',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

function Toggle({ className, variant, size, ...props }:
  React.ComponentProps<typeof TogglePrimitive.Root> & VariantProps<typeof toggleVariants>) {
  return <TogglePrimitive.Root data-slot="toggle" className={cn(toggleVariants({ variant, size, className }))} {...props}/>;
}

export { Toggle, toggleVariants };
