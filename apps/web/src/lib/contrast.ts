/**
 * WCAG 2.1 relative luminance and contrast, used by the palette test so a token
 * change cannot quietly drop body text below the AA floor. The formulas are the
 * specification's own; nothing here is tuned for this app's colours.
 */

/** `#rrggbb` (or `#rgb`) to its three 0..1 channels. */
export function parseHex(hex: string): [number, number, number] {
  const value = hex.trim().replace('#', '');
  const expanded =
    value.length === 3
      ? value
          .split('')
          .map((char) => `${char}${char}`)
          .join('')
      : value;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) throw new Error(`not a hex colour: ${hex}`);
  return [
    Number.parseInt(expanded.slice(0, 2), 16) / 255,
    Number.parseInt(expanded.slice(2, 4), 16) / 255,
    Number.parseInt(expanded.slice(4, 6), 16) / 255,
  ];
}

function channel(value: number): number {
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** The ratio the WCAG text criterion is written against, 1..21. */
export function contrastRatio(a: string, b: string): number {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

/** The AA floor for body text; large text may use 3:1, which nothing here relies on. */
export const AA_TEXT = 4.5;
