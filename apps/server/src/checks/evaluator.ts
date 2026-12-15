import type {
  CheckId,
  CheckStatus,
  LiveCheck,
  PrototypeSource,
} from '@kiln/protocol';

export type CheckOutcome = {
  readonly checkId: CheckId;
  readonly status: CheckStatus;
  readonly detail: string;
};

/**
 * The seam a real harness plugs into. The room authority ships one deterministic
 * offline evaluator; a browser (or Nexus) runner can implement the same interface
 * later without touching the loop surface.
 */
export type CheckEvaluator = {
  evaluate(source: PrototypeSource, checks: readonly LiveCheck[]): readonly CheckOutcome[];
};

type ElementNode = {
  readonly tag: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly text: string;
};

type SimpleSelector = {
  readonly tag: string | null;
  readonly id: string | null;
  readonly classes: readonly string[];
};

type CssDeclaration = {
  readonly property: string;
  readonly value: string;
};

type CssRule = {
  readonly selectors: readonly string[];
  readonly declarations: readonly CssDeclaration[];
};

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const NAMED_COLORS: Readonly<Record<string, string | null>> = {
  black: '#000000',
  white: '#ffffff',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  red: '#ff0000',
  maroon: '#800000',
  green: '#008000',
  blue: '#0000ff',
  navy: '#000080',
  yellow: '#ffff00',
  orange: '#ffa500',
  transparent: null,
};

function parseAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([^\s=/>]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  for (const match of raw.matchAll(pattern)) {
    const name = match[1];
    if (name === undefined) continue;
    attributes[name.toLowerCase()] = match[3] ?? match[4] ?? match[5] ?? '';
  }
  return attributes;
}

function collapseText(fragment: string): string {
  return fragment
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function readElementText(source: string, start: number, tag: string): string {
  if (VOID_TAGS.has(tag)) return '';
  const closing = source.toLowerCase().indexOf(`</${tag}>`, start);
  if (closing === -1) return '';
  return collapseText(source.slice(start, closing));
}

/**
 * A flat, deliberately small element model: opening tags with their attributes and
 * the text up to the matching close tag. It is enough for the check bar's
 * assertions and it is the same answer every time, which is what a CI gate needs.
 */
function parseHtml(html: string): ElementNode[] {
  const source = html.replace(/<!--[\s\S]*?-->/g, '');
  const nodes: ElementNode[] = [];
  const openTag = /<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\/?>/g;
  for (const match of source.matchAll(openTag)) {
    const rawTag = match[1];
    if (rawTag === undefined) continue;
    const tag = rawTag.toLowerCase();
    const start = (match.index ?? 0) + match[0].length;
    nodes.push({
      tag,
      attributes: parseAttributes(match[2] ?? ''),
      text: readElementText(source, start, tag),
    });
  }
  return nodes;
}

/**
 * Resolves the last compound of a selector (`#app .cta` -> `.cta`). Anything the
 * static model cannot express (pseudo-classes, attribute selectors, combinators
 * inside the compound) resolves to `null` and the check reports `skipped` rather
 * than guessing.
 */
function parseSelector(selector: string): SimpleSelector | null {
  const compounds = selector
    .trim()
    .split(/[\s>+~]+/)
    .filter((part) => part.length > 0);
  const compound = compounds[compounds.length - 1];
  if (compound === undefined) return null;
  const match = /^([a-zA-Z][\w-]*)?(?:#([\w-]+))?((?:\.[\w-]+)*)$/.exec(compound);
  if (match === null) return null;
  const tag = match[1] ?? null;
  const id = match[2] ?? null;
  const classes = (match[3] ?? '')
    .split('.')
    .filter((name) => name.length > 0);
  if (tag === null && id === null && classes.length === 0) return null;
  return { tag, id, classes };
}

function matchesSelector(node: ElementNode, selector: SimpleSelector): boolean {
  if (selector.tag !== null && node.tag !== selector.tag) return false;
  if (selector.id !== null && node.attributes['id'] !== selector.id) return false;
  if (selector.classes.length === 0) return true;
  const classNames = (node.attributes['class'] ?? '').split(/\s+/).filter((name) => name.length > 0);
  return selector.classes.every((name) => classNames.includes(name));
}

function declarationsOf(body: string): CssDeclaration[] {
  const declarations: CssDeclaration[] = [];
  for (const piece of body.split(';')) {
    const separator = piece.indexOf(':');
    if (separator === -1) continue;
    const property = piece.slice(0, separator).trim().toLowerCase();
    const value = piece.slice(separator + 1).trim();
    if (property.length === 0 || value.length === 0) continue;
    declarations.push({ property, value });
  }
  return declarations;
}

/** Flat stylesheet parsing: at-rules are not interpreted, comments are dropped. */
function parseCss(css: string): CssRule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: CssRule[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '')
      .split(',')
      .map((selector) => selector.trim())
      .filter((selector) => selector.length > 0);
    rules.push({ selectors, declarations: declarationsOf(match[2] ?? '') });
  }
  return rules;
}

function resolvedStyle(
  node: ElementNode,
  rules: readonly CssRule[],
  property: string,
): string | null {
  let value: string | null = null;
  for (const rule of rules) {
    const applies = rule.selectors.some((selector) => {
      const parsed = parseSelector(selector);
      return parsed !== null && matchesSelector(node, parsed);
    });
    if (!applies) continue;
    for (const declaration of rule.declarations) {
      if (declaration.property === property) value = declaration.value;
    }
  }
  const inline = node.attributes['style'];
  if (inline !== undefined) {
    for (const declaration of declarationsOf(inline)) {
      if (declaration.property === property) value = declaration.value;
    }
  }
  return value;
}

type Rgb = {
  readonly r: number;
  readonly g: number;
  readonly b: number;
};

function parseColor(value: string | null): Rgb | null {
  if (value === null) return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  if (Object.hasOwn(NAMED_COLORS, trimmed)) {
    const named = NAMED_COLORS[trimmed];
    return named === null || named === undefined ? null : parseColor(named);
  }
  const short = /^#([0-9a-f]{3})$/.exec(trimmed);
  if (short !== null) {
    const digits = short[1] ?? '';
    return {
      r: Number.parseInt(`${digits.charAt(0)}${digits.charAt(0)}`, 16),
      g: Number.parseInt(`${digits.charAt(1)}${digits.charAt(1)}`, 16),
      b: Number.parseInt(`${digits.charAt(2)}${digits.charAt(2)}`, 16),
    };
  }
  const long = /^#([0-9a-f]{6})$/.exec(trimmed);
  if (long !== null) {
    const digits = long[1] ?? '';
    return {
      r: Number.parseInt(digits.slice(0, 2), 16),
      g: Number.parseInt(digits.slice(2, 4), 16),
      b: Number.parseInt(digits.slice(4, 6), 16),
    };
  }
  const functional = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/.exec(trimmed);
  if (functional !== null) {
    return {
      r: Number(functional[1]),
      g: Number(functional[2]),
      b: Number(functional[3]),
    };
  }
  return null;
}

function relativeLuminance({ r, g, b }: Rgb): number {
  const channel = (value: number): number => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

function pixelLength(value: string): number | null {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value.trim().toLowerCase());
  if (match === null) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Static horizontal overflow: the widest declared fixed width compared against the
 * viewport. Computed layout is a browser's job, so a fluid layout measures zero and
 * only a fixed width wider than the viewport is reported.
 */
function measureOverflowPx(
  elements: readonly ElementNode[],
  rules: readonly CssRule[],
  viewportWidth: number,
): number {
  let overflow = 0;
  const consider = (property: string, value: string): void => {
    if (property !== 'width' && property !== 'min-width') return;
    const pixels = pixelLength(value);
    if (pixels === null) return;
    overflow = Math.max(overflow, pixels - viewportWidth);
  };
  for (const rule of rules) {
    for (const declaration of rule.declarations) consider(declaration.property, declaration.value);
  }
  for (const node of elements) {
    const inline = node.attributes['style'];
    if (inline === undefined) continue;
    for (const declaration of declarationsOf(inline)) consider(declaration.property, declaration.value);
  }
  return Math.max(0, overflow);
}

function countConsoleErrors(source: PrototypeSource): number {
  const pattern = /console\s*\.\s*error\s*\(/g;
  const fromScript = source.js.match(pattern)?.length ?? 0;
  let fromHtml = 0;
  for (const match of source.html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    fromHtml += (match[1] ?? '').match(pattern)?.length ?? 0;
  }
  return fromScript + fromHtml;
}

function hasAccessibleName(node: ElementNode): boolean {
  const label = node.attributes['aria-label'] ?? node.attributes['title'] ?? '';
  return label.trim().length > 0;
}

function labelledByFor(node: ElementNode, elements: readonly ElementNode[]): boolean {
  const id = node.attributes['id'];
  if (id === undefined || id.length === 0) return false;
  return elements.some(
    (candidate) => candidate.tag === 'label' && candidate.attributes['for'] === id,
  );
}

/** The deterministic a11y subset: images, controls and form fields with no name. */
function countA11yViolations(
  node: ElementNode,
  elements: readonly ElementNode[],
): number {
  switch (node.tag) {
    case 'img': {
      const alt = node.attributes['alt'];
      return alt === undefined || alt.trim().length === 0 ? 1 : 0;
    }
    case 'button':
    case 'a': {
      if (node.text.length > 0 || hasAccessibleName(node)) return 0;
      return 1;
    }
    case 'input': {
      const type = (node.attributes['type'] ?? 'text').toLowerCase();
      if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset') return 0;
      if (hasAccessibleName(node) || labelledByFor(node, elements)) return 0;
      return 1;
    }
    case 'textarea':
    case 'select': {
      return hasAccessibleName(node) || labelledByFor(node, elements) ? 0 : 1;
    }
    default:
      return 0;
  }
}

function outcome(checkId: CheckId, passed: boolean, detail: string): CheckOutcome {
  return { checkId, status: passed ? 'passed' : 'failed', detail };
}

function skipped(checkId: CheckId, detail: string): CheckOutcome {
  return { checkId, status: 'skipped', detail };
}

function evaluateDomAssertion(
  check: Extract<LiveCheck, { kind: 'dom-assertion' }>,
  elements: readonly ElementNode[],
): CheckOutcome {
  const selector = parseSelector(check.selector);
  if (selector === null) {
    return skipped(check.checkId, `selector "${check.selector}" is not statically resolvable`);
  }
  const matched = elements.filter((node) => matchesSelector(node, selector));
  switch (check.assertion) {
    case 'exists':
      return outcome(
        check.checkId,
        matched.length > 0,
        `${matched.length} element(s) match "${check.selector}"`,
      );
    case 'not-exists':
      return outcome(
        check.checkId,
        matched.length === 0,
        `${matched.length} element(s) match "${check.selector}"`,
      );
    case 'text-equals': {
      const expected = (check.expected ?? '').trim();
      const actual = matched[0]?.text ?? '';
      return outcome(
        check.checkId,
        matched.length > 0 && actual === expected,
        `text "${actual}" vs expected "${expected}"`,
      );
    }
    case 'count-at-least': {
      const expected = Number.parseInt(check.expected ?? '', 10);
      if (!Number.isInteger(expected)) {
        return skipped(check.checkId, `expected "${check.expected ?? ''}" is not a count`);
      }
      return outcome(
        check.checkId,
        matched.length >= expected,
        `${matched.length} element(s) match, need ${expected}`,
      );
    }
  }
}

/**
 * Pure, deterministic evaluation of one Live Check Bar against a prototype source.
 * No browser, no network, no clock: the same source and checks always produce the
 * same outcomes, which is what makes a trial score replayable.
 */
export function evaluateChecks(
  source: PrototypeSource,
  checks: readonly LiveCheck[],
): CheckOutcome[] {
  const elements = parseHtml(source.html);
  const rules = parseCss(source.css);
  return checks.map((check) => {
    switch (check.kind) {
      case 'console-error': {
        const errors = countConsoleErrors(source);
        return outcome(
          check.checkId,
          errors <= check.maxErrors,
          `${errors} console.error call(s), max ${check.maxErrors}`,
        );
      }
      case 'overflow': {
        const overflow = measureOverflowPx(elements, rules, check.viewportWidth);
        return outcome(
          check.checkId,
          overflow <= check.maxHorizontalOverflowPx,
          `${overflow}px horizontal overflow at ${check.viewportWidth}px, max ${check.maxHorizontalOverflowPx}px`,
        );
      }
      case 'contrast': {
        const selector = parseSelector(check.selector);
        const node =
          selector === null ? undefined : elements.find((candidate) => matchesSelector(candidate, selector));
        if (node === undefined) return skipped(check.checkId, `no element matches "${check.selector}"`);
        const foreground = parseColor(resolvedStyle(node, rules, 'color'));
        const background = parseColor(resolvedStyle(node, rules, 'background-color'));
        if (foreground === null || background === null) {
          return skipped(check.checkId, `colours of "${check.selector}" are not statically resolvable`);
        }
        const ratio = contrastRatio(foreground, background);
        return outcome(
          check.checkId,
          ratio >= check.minRatio,
          `contrast ${ratio.toFixed(2)}:1, min ${check.minRatio}:1`,
        );
      }
      case 'a11y': {
        const selector = parseSelector(check.selector);
        if (selector === null) {
          return skipped(check.checkId, `selector "${check.selector}" is not statically resolvable`);
        }
        if (!elements.some((node) => matchesSelector(node, selector))) {
          return skipped(check.checkId, `no element matches "${check.selector}"`);
        }
        const violations = elements.reduce(
          (total, node) => total + countA11yViolations(node, elements),
          0,
        );
        return outcome(
          check.checkId,
          violations <= check.maxViolations,
          `${violations} violation(s) in the document, max ${check.maxViolations}`,
        );
      }
      case 'dom-assertion':
        return evaluateDomAssertion(check, elements);
    }
  });
}

export const staticCheckEvaluator: CheckEvaluator = { evaluate: evaluateChecks };
