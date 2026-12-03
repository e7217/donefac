import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/src/lib/utils';
import { Checkbox } from '@/src/components/ui/checkbox';

/*
 * Multi-select used by the workflow and issue schema settings. It stays a native <details>/<summary>
 * disclosure on purpose: specs in several areas open it through summary[aria-label="…"], and each option
 * is a Radix Checkbox named "<label> · <option>". The summary matches NativeSelect's 32px metrics.
 * `inline` renders the option panel in the flow instead of as a floating panel.
 */
export function SettingsMultiSelect({ label, options, value, emptyLabel, hint, onChange, disabledOptions = [], inline = false, includeUnknown = true, className }: {
  label: string;
  options: Record<string, string>;
  value: string[];
  emptyLabel: string;
  hint?: ReactNode;
  onChange: (value: string[]) => void;
  disabledOptions?: string[];
  inline?: boolean;
  /* Lists selected keys that are no longer offered as "사용할 수 없음 · <key>" so they can be cleared. */
  includeUnknown?: boolean;
  className?: string;
}) {
  return <details className={cn('relative min-w-0', className)}>
    <summary aria-label={label} className="flex h-8 cursor-pointer list-none items-center justify-between gap-1.5 overflow-hidden rounded-md border border-input bg-surface-1 px-2.5 text-xs text-fg-secondary transition-colors outline-none hover:border-border-strong focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-ring/40 [&::-webkit-details-marker]:hidden">
      <span className="min-w-0 truncate">{value.length ? value.map(key => options[key] || key).join(', ') : emptyLabel}</span>
      <ChevronDown className="size-3.5 shrink-0 text-fg-tertiary" aria-hidden="true" />
    </summary>
    <div className={cn('rounded-md border border-border-default bg-surface-1 p-2.5',
      inline ? 'mt-1.5 min-w-0' : 'absolute top-9 left-0 z-20 max-h-64 min-w-48 overflow-auto shadow-md')}>
      {hint && <p className="mt-0 mb-2 max-w-48 text-xs leading-relaxed text-fg-tertiary">{hint}</p>}
      {Object.entries(includeUnknown ? { ...Object.fromEntries(value.filter(key => !Object.hasOwn(options, key)).map(key => [key, `사용할 수 없음 · ${key}`])), ...options } : options)
        .map(([key, title]) => <label key={key} className={cn('flex cursor-pointer items-center gap-2 px-0.5 py-1.5 text-xs text-fg-secondary',
          inline ? '[overflow-wrap:anywhere]' : 'whitespace-nowrap')}>
          <Checkbox aria-label={`${label} · ${title}`} checked={value.includes(key)} disabled={disabledOptions.includes(key) && !value.includes(key)}
            onCheckedChange={checked => onChange(checked === true ? [...value, key] : value.filter(item => item !== key))} />{title}
        </label>)}
    </div>
  </details>;
}
