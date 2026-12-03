import type { ComponentProps } from 'react';
import { cn } from '@/src/lib/utils';

/*
 * Workspace settings card: the shadcn Card surface (radius-xl, subtle border, shadow-xs) laid out
 * as a <section>, so cards that carry aria-label/aria-labelledby keep their region role.
 */
export function SettingsCard({ className, ...props }: ComponentProps<'section'>) {
  return <section data-slot="card" className={cn(
    'mb-5 flex min-w-0 flex-col rounded-xl border border-border-subtle bg-surface-1 p-6 text-fg-primary shadow-xs max-[680px]:p-4.5',
    className)} {...props}/>;
}

/* Title row: heading on the left, badge or actions on the right. */
export function SettingsCardHeading({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="card-header" className={cn('flex items-center justify-between gap-2.5 pb-4', className)} {...props}/>;
}

export function SettingsCardTitle({ className, ...props }: ComponentProps<'h2'>) {
  return <h2 className={cn('m-0 flex items-center gap-2 text-lg font-semibold text-fg-primary', className)} {...props}/>;
}

/* Shared form styles for settings screens (replacing issue-form-label / issue-form-error from issues.css). */
export const settingsFieldLabel = 'flex min-w-0 flex-col gap-1.5 text-xs font-medium text-fg-tertiary';
export const settingsError = 'rounded-md border border-danger-border bg-danger-subtle px-3 py-2.5 text-sm leading-relaxed text-danger-fg';
