// Readable text on data colours (user, project, type, status and label
// colours stored on records). The stored colour never changes; these helpers
// derive a display colour that keeps normal text at WCAG AA contrast (4.5:1).

export const AA_TEXT_CONTRAST = 4.5;
/** Mirrors --bg-surface-1 in app/tokens.css. */
export const SURFACE_HEX = '#ffffff';
/** Mirrors --bg-layer-1 in app/tokens.css (chips, badges and hovered rows). */
export const LAYER_1_HEX = '#f2f5f3';
/** Mirrors --fg-primary in app/tokens.css: the near-black used for dark text. */
export const DARK_TEXT_HEX = '#263338';
/** Mirrors --fg-on-color in app/tokens.css. */
export const LIGHT_TEXT_HEX = '#ffffff';

type Rgb = [number, number, number];

export function parseHex(value: string | null | undefined): Rgb | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value?.trim() ?? '');
  if (!match) return null;
  const hex = match[1].length === 3 ? [...match[1]].map(c => c + c).join('') : match[1];
  return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

function toHex(rgb: Rgb) {
  return '#' + rgb.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
}

function luminance([r, g, b]: Rgb) {
  const channel = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2 contrast ratio of two hex colours, or null when either is not a hex colour. */
export function contrastRatio(a: string, b: string): number | null {
  const x = parseHex(a), y = parseHex(b);
  if (!x || !y) return null;
  const l1 = luminance(x), l2 = luminance(y);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Same result as CSS `color-mix(in srgb, color weight, base)`. */
export function mixHex(color: string, base: string, weight: number): string {
  const c = parseHex(color), b = parseHex(base);
  if (!c || !b) return color;
  return toHex([0, 1, 2].map(i => c[i] * weight + b[i] * (1 - weight)) as Rgb);
}

/** Near-black or white, whichever reads better on the given background. */
export function readableTextOn(background: string | null | undefined): string {
  const dark = contrastRatio(DARK_TEXT_HEX, background ?? '') ?? 0;
  const light = contrastRatio(LIGHT_TEXT_HEX, background ?? '') ?? 0;
  if (!dark && !light) return LIGHT_TEXT_HEX;
  return light >= AA_TEXT_CONTRAST || light >= dark ? LIGHT_TEXT_HEX : DARK_TEXT_HEX;
}

/**
 * The data colour itself when it already reaches `min` contrast against every
 * surface, otherwise the same hue darkened (or lightened on dark surfaces) step
 * by step until it does. Use it for a data colour drawn as text, and for a data
 * colour filled behind white text (contrast is symmetric, so pass white).
 * Values that are not hex colours (CSS variables, empty) are returned as is.
 */
export function readableTint(color: string | null | undefined, surfaces: string | readonly string[] = SURFACE_HEX, min = AA_TEXT_CONTRAST): string {
  const rgb = parseHex(color);
  const list = (typeof surfaces === 'string' ? [surfaces] : [...surfaces]).filter(s => parseHex(s));
  if (!rgb || !color || !list.length) return color ?? '';
  const passes = (hex: string) => list.every(s => (contrastRatio(hex, s) ?? 0) >= min);
  const normalized = toHex(rgb);
  if (passes(normalized)) return normalized;
  // Mix toward the text colour, like `color-mix(in srgb, color, var(--fg-primary))`
  // elsewhere in the app: the hue stays recognisable and the result is calmer
  // than lowering lightness at full saturation.
  const target = list.every(s => luminance(parseHex(s)!) > 0.18) ? DARK_TEXT_HEX : LIGHT_TEXT_HEX;
  for (let step = 1; step <= 50; step++) {
    const candidate = mixHex(normalized, target, 1 - step * 0.02);
    if (passes(candidate)) return candidate;
  }
  return target;
}

/** Fill for an avatar or chip that shows white text on a data colour. */
export function readableFill(color: string | null | undefined): string {
  return readableTint(color, LIGHT_TEXT_HEX);
}
