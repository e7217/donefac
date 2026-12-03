import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/src/lib/utils';

/**
 * The only select primitive: a styled native <select>, so selectOption(), getByRole('combobox'),
 * FormData name= reads, refs and querySelector('select') focus code keep working.
 * `size` is the visual size; use `htmlSize` for the native visible-row count.
 * `multiple` drops the chevron and lets the list grow.
 */
function NativeSelect({ className, wrapperClassName, size = 'default', htmlSize, multiple, ...props }:
  Omit<React.ComponentProps<'select'>, 'size'> & { size?: 'sm' | 'default'; htmlSize?: number; wrapperClassName?: string }) {
  return (
    <div data-slot="native-select-wrapper" className={cn('group/native-select relative w-fit min-w-0 has-[select:disabled]:opacity-55', wrapperClassName)}>
      <select
        data-slot="native-select"
        data-size={size}
        size={htmlSize}
        multiple={multiple}
        className={cn(
          'w-full min-w-0 appearance-none rounded-md border border-input bg-surface-1 text-sm text-fg-primary outline-none transition-colors',
          'focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:cursor-not-allowed',
          'aria-invalid:border-danger aria-invalid:ring-danger/20',
          multiple ? 'h-auto px-2 py-1' : 'h-8 py-0 pr-8 pl-2.5 data-[size=sm]:h-7 data-[size=sm]:pr-7 data-[size=sm]:pl-2 data-[size=sm]:text-xs',
          className,
        )}
        {...props}
      />
      {!multiple && <ChevronDown data-slot="native-select-icon" aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-fg-tertiary select-none group-has-[select[data-size=sm]]/native-select:right-2 group-has-[select[data-size=sm]]/native-select:size-3.5"/>}
    </div>
  );
}

function NativeSelectOption(props: React.ComponentProps<'option'>) {
  return <option data-slot="native-select-option" {...props}/>;
}

function NativeSelectOptGroup(props: React.ComponentProps<'optgroup'>) {
  return <optgroup data-slot="native-select-optgroup" {...props}/>;
}

export { NativeSelect, NativeSelectOption, NativeSelectOptGroup };
