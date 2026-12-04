/**
 * Per-browser view preference: the issue detail panel width and its properties column width.
 * Both are dragged by the user; null means "use the default layout".
 */
export const ISSUE_PANEL_LAYOUT_KEY = 'donefac.issue-panel-layout.v1';

export const ISSUE_PANEL_MIN_WIDTH = 560;
export const ISSUE_PANEL_DEFAULT_WIDTH = 1200;
/** The panel always leaves this much of the page visible on its left. */
export const ISSUE_PANEL_VIEWPORT_GAP = 48;

export const ISSUE_PROPERTIES_MIN_WIDTH = 220;
export const ISSUE_PROPERTIES_DEFAULT_WIDTH = 260;
export const ISSUE_PROPERTIES_MAX_WIDTH = 440;

export const ISSUE_LAYOUT_KEYBOARD_STEP = 16;

export type IssuePanelLayout = { panelWidth: number | null; propertiesWidth: number | null };

const clamp = (value: number, min: number, max: number) => Math.round(Math.min(Math.max(value, min), Math.max(min, max)));

export function issuePanelMaxWidth(viewportWidth: number): number {
  return Math.max(ISSUE_PANEL_MIN_WIDTH, viewportWidth - ISSUE_PANEL_VIEWPORT_GAP);
}

export function clampIssuePanelWidth(width: number, viewportWidth: number): number {
  return clamp(width, ISSUE_PANEL_MIN_WIDTH, issuePanelMaxWidth(viewportWidth));
}

export function clampIssuePropertiesWidth(width: number): number {
  return clamp(width, ISSUE_PROPERTIES_MIN_WIDTH, ISSUE_PROPERTIES_MAX_WIDTH);
}

/** The panel is anchored to the right edge, so dragging its left edge leftwards widens it. */
export function dragIssuePanelWidth(startWidth: number, startX: number, clientX: number, viewportWidth: number): number {
  return clampIssuePanelWidth(startWidth + (startX - clientX), viewportWidth);
}

/** The properties column sits on the right, so dragging its left edge leftwards widens it. */
export function dragIssuePropertiesWidth(startWidth: number, startX: number, clientX: number): number {
  return clampIssuePropertiesWidth(startWidth + (startX - clientX));
}

/**
 * Arrow keys move the separator the way it looks: ArrowLeft moves the edge left (wider, since
 * both edges grow leftwards). Home/End jump to the minimum/maximum. Returns null for other keys.
 */
export function keyboardLayoutWidth(width: number, key: string, min: number, max: number): number | null {
  if (key === 'ArrowLeft') return clamp(width + ISSUE_LAYOUT_KEYBOARD_STEP, min, max);
  if (key === 'ArrowRight') return clamp(width - ISSUE_LAYOUT_KEYBOARD_STEP, min, max);
  if (key === 'Home') return clamp(min, min, max);
  if (key === 'End') return clamp(max, min, max);
  return null;
}

function validWidth(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

export function readIssuePanelLayout(storage: Storage | undefined): IssuePanelLayout {
  try {
    const raw = storage?.getItem(ISSUE_PANEL_LAYOUT_KEY);
    if (!raw) return { panelWidth: null, propertiesWidth: null };
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    const propertiesWidth = validWidth(parsed?.propertiesWidth);
    return {
      panelWidth: validWidth(parsed?.panelWidth),
      propertiesWidth: propertiesWidth === null ? null : clampIssuePropertiesWidth(propertiesWidth),
    };
  } catch {
    return { panelWidth: null, propertiesWidth: null };
  }
}

export function writeIssuePanelLayout(storage: Storage | undefined, layout: IssuePanelLayout): void {
  try {
    if (layout.panelWidth === null && layout.propertiesWidth === null) storage?.removeItem(ISSUE_PANEL_LAYOUT_KEY);
    else storage?.setItem(ISSUE_PANEL_LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // A blocked storage only loses the view preference.
  }
}
