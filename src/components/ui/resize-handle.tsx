import * as React from 'react';
import { cn } from '@/src/lib/utils';

type Drag = { pointerId: number; startX: number; startWidth: number; pending: number; moved: boolean };

const DRAG_THRESHOLD = 3;

export type ResizeHandleProps = Omit<React.ComponentProps<'div'>, 'onChange' | 'children'> & {
  label: string;
  /** Current width in px; also the separator's aria-valuenow. */
  value: number;
  min: number;
  max: number;
  /** Maps a drag from startX to clientX onto a new width (already clamped). */
  dragWidth: (startWidth: number, startX: number, clientX: number) => number;
  /** Maps a key press onto a new width, or null when the key does nothing. */
  keyboardWidth: (width: number, key: string) => number | null;
  /** persist=false while dragging (live preview), true when the gesture ends. */
  onWidthChange: (width: number, persist: boolean) => void;
  /** Double-click restores the default width. */
  onReset?: () => void;
};

/**
 * A vertical separator that resizes the element beside it. The parent must be positioned
 * (`relative`); the handle straddles the parent's left edge. Drag is rAF-throttled, arrow keys
 * and Home/End resize, double-click resets. Same interaction as the sidebar's resize handle.
 */
export function ResizeHandle({ label, value, min, max, dragWidth, keyboardWidth, onWidthChange, onReset, className, ...props }: ResizeHandleProps) {
  const drag = React.useRef<Drag | null>(null);
  const frame = React.useRef<number | null>(null);
  const [resizing, setResizing] = React.useState(false);
  React.useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
  }, []);

  const finish = (event: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null; }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setResizing(false);
    if (current.moved) onWidthChange(commit ? current.pending : current.startWidth, true);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      tabIndex={0}
      title={`${label} · 끌어서 조절, 두 번 누르면 기본 너비`}
      data-slot="resize-handle"
      data-resizing={resizing ? 'true' : undefined}
      {...props}
      className={cn(
        'absolute inset-y-0 left-0 z-20 flex w-3 -translate-x-1/2 cursor-col-resize touch-none outline-none select-none',
        'after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:transition-colors',
        'hover:after:bg-brand-border focus-visible:after:bg-brand data-[resizing=true]:after:bg-brand',
        className,
      )}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: value, pending: value, moved: false };
        setResizing(true);
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        if (!current.moved && Math.abs(event.clientX - current.startX) < DRAG_THRESHOLD) return;
        current.moved = true;
        current.pending = dragWidth(current.startWidth, current.startX, event.clientX);
        if (frame.current === null) {
          frame.current = requestAnimationFrame(() => {
            frame.current = null;
            if (drag.current) onWidthChange(drag.current.pending, false);
          });
        }
      }}
      onPointerUp={event => finish(event, true)}
      onPointerCancel={event => finish(event, false)}
      onDoubleClick={() => onReset?.()}
      onKeyDown={event => {
        const next = keyboardWidth(value, event.key);
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        onWidthChange(next, true);
      }}
    />
  );
}
