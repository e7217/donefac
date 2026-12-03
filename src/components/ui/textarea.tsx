import * as React from 'react';
import { cn } from '@/src/lib/utils';

/* React 19 passes `ref` as a prop, so spreading props keeps selection/focus restore working. */
function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return <textarea data-slot="textarea" className={cn(
    'block min-h-16 w-full min-w-0 resize-y rounded-md border border-input bg-surface-1 px-2.5 py-1.5 text-sm text-fg-primary outline-none transition-colors placeholder:text-fg-placeholder',
    'focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-55',
    'aria-invalid:border-danger aria-invalid:ring-danger/20',
    className)} {...props}/>;
}

export { Textarea };
