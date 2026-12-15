import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AA_TEXT, contrastRatio, parseHex } from './contrast';

/**
 * The palette is measured, not eyeballed.
 *
 * Every pairing below is one the studio actually renders: body copy on the paper
 * stock, the faint meta line on a card and on the panel, a status pill on its own
 * soft ground, and the focus ring on each surface it can land on. Reading the
 * tokens out of `styles.css` means a colour tweak that dims body text fails here
 * rather than in a judge's browser.
 */
const CSS = readFileSync(fileURLToPath(new URL('../styles.css', import.meta.url)), 'utf8');

function token(name: string): string {
  const match = new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{3,8})`).exec(CSS);
  if (match?.[1] === undefined) throw new Error(`styles.css has no --color-${name}`);
  return match[1];
}

const PAPER = token('paper');
const PAPER_DEEP = token('paper-deep');
const INK = token('ink');
const INK_SOFT = token('ink-soft');
const INK_FAINT = token('ink-faint');
const ACCENT = token('accent');
const ACCENT_SOFT = token('accent-soft');
const SLATE_DEEP = token('slate-deep');
const OK = token('ok');
const OK_SOFT = token('ok-soft');
const WARN = token('warn');
const WARN_SOFT = token('warn-soft');
const DANGER = token('danger');
const DANGER_SOFT = token('danger-soft');
const FOCUS = token('focus');

/** The two light grounds a panel can sit on, kept here because they are not tokens. */
const PANEL = '#fffdf8';
const FOOTER = '#fbf8f1';

const TEXT_PAIRS: ReadonlyArray<readonly [string, string, string]> = [
  ['ink', INK, PAPER],
  ['ink on panel', INK, PANEL],
  ['ink on footer', INK, FOOTER],
  ['ink-soft', INK_SOFT, PAPER],
  ['ink-soft on panel', INK_SOFT, PANEL],
  ['ink-soft on deep paper', INK_SOFT, PAPER_DEEP],
  ['ink-soft on footer', INK_SOFT, FOOTER],
  ['ink-faint', INK_FAINT, PAPER],
  ['ink-faint on panel', INK_FAINT, PANEL],
  ['ink-faint on deep paper', INK_FAINT, PAPER_DEEP],
  ['ink-faint on footer', INK_FAINT, FOOTER],
  ['paper on ink', PAPER, INK],
  ['paper on slate', PAPER, SLATE_DEEP],
  ['paper on accent', PAPER, ACCENT],
  ['accent', ACCENT, PAPER],
  ['accent on panel', ACCENT, PANEL],
  ['accent on its own soft ground', ACCENT, ACCENT_SOFT],
  ['ok on its soft ground', OK, OK_SOFT],
  ['warn on its soft ground', WARN, WARN_SOFT],
  ['danger on its soft ground', DANGER, DANGER_SOFT],
  ['danger on paper', DANGER, PAPER],
  ['warn on panel', WARN, PANEL],
];

describe('the studio palette clears WCAG AA for text', () => {
  for (const [label, foreground, background] of TEXT_PAIRS) {
    it(`${label} reaches ${AA_TEXT}:1`, () => {
      const ratio = contrastRatio(foreground, background);
      expect(
        ratio,
        `${foreground} on ${background} is ${ratio.toFixed(2)}:1, below the AA floor of ${AA_TEXT}:1`,
      ).toBeGreaterThanOrEqual(AA_TEXT);
    });
  }
});

describe('the focus ring is visible on every surface it can land on', () => {
  // The ring is drawn with a 2px offset, so it sits on the surface behind the
  // control rather than on the control's own fill. These are those surfaces.
  const SURFACES: ReadonlyArray<readonly [string, string]> = [
    ['the paper stock', PAPER],
    ['the deep stock', PAPER_DEEP],
    ['a panel', PANEL],
    ['a footer', FOOTER],
    ['a white row', '#ffffff'],
    ['an accent-soft pill ground', ACCENT_SOFT],
  ];

  for (const [label, surface] of SURFACES) {
    it(`is at least 3:1 against ${label}`, () => {
      const ratio = contrastRatio(FOCUS, surface);
      expect(
        ratio,
        `the focus ring is ${ratio.toFixed(2)}:1 on ${surface}; non-text contrast needs 3:1`,
      ).toBeGreaterThanOrEqual(3);
    });
  }
});

describe('the contrast helper agrees with the specification', () => {
  it('gives 21:1 for black on white and 1:1 for a colour against itself', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio(INK, INK)).toBeCloseTo(1, 10);
  });

  it('expands a three-digit hex', () => {
    expect(parseHex('#fff')).toEqual([1, 1, 1]);
    expect(parseHex('#000')).toEqual([0, 0, 0]);
  });

  it('refuses a value that is not a colour', () => {
    expect(() => parseHex('rebeccapurple')).toThrow(/not a hex colour/);
  });
});
