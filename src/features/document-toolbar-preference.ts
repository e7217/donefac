import { createViewPreference, readViewPreference, writeViewPreference } from '../hooks/use-view-preference';

export { readViewPreference as readDocumentPreference, writeViewPreference as writeDocumentPreference };

/* Per-browser on/off view preferences of the document screen. They live in localStorage and default to off. */

/** Whether the document formatting toolbar is shown, like Plane's "Sticky toolbar". */
export const DOCUMENT_TOOLBAR_KEY = 'donefac.documents.toolbar.v1';
/** Whether the document body uses the full width of the screen, like Notion's "Full width". */
export const DOCUMENT_FULL_WIDTH_KEY = 'donefac.documents.full-width.v1';

export const readDocumentToolbar = (storage: Storage | null | undefined) => readViewPreference(storage, DOCUMENT_TOOLBAR_KEY);
export const writeDocumentToolbar = (storage: Storage | null | undefined, shown: boolean) => writeViewPreference(storage, DOCUMENT_TOOLBAR_KEY, shown);

export const useDocumentToolbarPreference = createViewPreference(DOCUMENT_TOOLBAR_KEY);
export const useDocumentFullWidthPreference = createViewPreference(DOCUMENT_FULL_WIDTH_KEY);
