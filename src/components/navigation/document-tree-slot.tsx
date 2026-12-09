import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

/*
 * Like Notion and Docmost, the document list sits in the app sidebar under 문서.
 * The documents screen keeps owning the list (search, filters, drag and drop, dialogs)
 * and renders it into this slot with a portal. Without a slot (collapsed sidebar,
 * mobile sheet) the list stays beside the document as before.
 */
type Slot = { target: HTMLElement | null; setTarget: (element: HTMLElement | null) => void };
const DocumentTreeSlotContext = createContext<Slot | null>(null);

export function DocumentTreeSlotProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const value = useMemo(() => ({ target, setTarget }), [target]);
  return <DocumentTreeSlotContext.Provider value={value}>{children}</DocumentTreeSlotContext.Provider>;
}

export function DocumentTreeSlot({ className }: { className?: string }) {
  const slot = useContext(DocumentTreeSlotContext);
  return <div ref={slot?.setTarget} className={className} data-document-tree-slot="" />;
}

export function useDocumentTreeTarget() {
  return useContext(DocumentTreeSlotContext)?.target ?? null;
}
