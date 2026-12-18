import { useLayoutEffect, useState, type RefObject } from 'react';

/** Measure the available work area after the resizable sidebar and page padding. */
export function useNarrowContent(element: RefObject<HTMLElement | null>, threshold: number) {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const node = element.current;
    if (!node) return;
    const measure = () => setNarrow(node.clientWidth < threshold);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [element, threshold]);
  return narrow;
}
