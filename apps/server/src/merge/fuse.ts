import type { MergePart, PrototypeSource } from '@kiln/protocol';

/**
 * Cherry-pick fusion: take the parts a human selected from a source branch and
 * splice them into a target revision, producing one candidate source. It is
 * deliberately a text transform over the same flat element model the check bar
 * reads, so fusing is deterministic and the fused result is exactly what the checks
 * then measure.
 *
 * Granularity decides how much travels with the part:
 * - `element` moves the matched element and everything inside it;
 * - `section` moves the element *and* the stylesheet rules that style it, which is
 *   what "take that section from the other branch" means in practice.
 */

type Span = {
  readonly start: number;
  readonly end: number;
};

type ElementMatch = {
  readonly tag: string;
  readonly id: string | null;
  readonly classes: readonly string[];
  readonly span: Span;
};

type SimpleSelector = {
  readonly tag: string | null;
  readonly id: string | null;
  readonly classes: readonly string[];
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

const OPEN_TAG = /<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;

/** The last compound of a selector, matching the check bar's own resolution rule. */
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

type ElementAttributes = {
  readonly tag: string;
  readonly attributes: Record<string, string>;
};

function matches(node: ElementAttributes, selector: SimpleSelector): boolean {
  if (selector.tag !== null && node.tag !== selector.tag) return false;
  if (selector.id !== null && node.attributes['id'] !== selector.id) return false;
  if (selector.classes.length === 0) return true;
  const classNames = (node.attributes['class'] ?? '').split(/\s+/).filter((name) => name.length > 0);
  return selector.classes.every((name) => classNames.includes(name));
}

/** End of an element's subtree: the matching close tag, counted through nesting. */
function subtreeEnd(html: string, openTagEnd: number, tag: string): number {
  const pattern = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  pattern.lastIndex = openTagEnd;
  let depth = 1;
  for (const match of html.matchAll(pattern)) {
    depth += match[1] === '/' ? -1 : 1;
    if (depth === 0) return (match.index ?? 0) + match[0].length;
  }
  return html.length;
}

function stripComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

/**
 * The first element in `html` that the selector resolves to, with the span of its
 * whole subtree. `null` means the document does not contain that part. Spans are
 * only meaningful for comment-free markup, which is what `fusePrototypeSource`
 * hands in: a comment could otherwise contain a close tag and split a subtree.
 */
function findElement(html: string, selector: string): ElementMatch | null {
  const parsed = parseSelector(selector);
  if (parsed === null) return null;
  const source = stripComments(html);
  for (const match of source.matchAll(OPEN_TAG)) {
    const rawTag = match[1];
    if (rawTag === undefined) continue;
    const tag = rawTag.toLowerCase();
    const attributes = parseAttributes(match[2] ?? '');
    if (!matches({ tag, attributes }, parsed)) continue;
    const start = match.index ?? 0;
    const openTagEnd = start + match[0].length;
    const selfClosing = match[3] === '/' || VOID_TAGS.has(tag);
    const id = attributes['id'] ?? null;
    const classes = (attributes['class'] ?? '')
      .split(/\s+/)
      .filter((name) => name.length > 0);
    return {
      tag,
      id: id === null || id.length === 0 ? null : id,
      classes,
      span: { start, end: selfClosing ? openTagEnd : subtreeEnd(source, openTagEnd, tag) },
    };
  }
  return null;
}

function insertAtBodyEnd(html: string, chunk: string): string {
  const closing = /<\/body\s*>/i.exec(html);
  if (closing === null || closing.index === undefined) return `${html}${chunk}`;
  return `${html.slice(0, closing.index)}${chunk}${html.slice(closing.index)}`;
}

function normaliseSelectors(selectorText: string): string {
  return selectorText
    .split(',')
    .map((selector) => selector.trim().replace(/\s+/g, ' '))
    .filter((selector) => selector.length > 0)
    .sort()
    .join(',');
}

type CssRule = {
  readonly selectorText: string;
  readonly body: string;
};

function parseCssRules(css: string): CssRule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: CssRule[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectorText = (match[1] ?? '').trim();
    if (selectorText.length === 0) continue;
    rules.push({ selectorText, body: match[2] ?? '' });
  }
  return rules;
}

/**
 * Copies the source rules that style the fused element. A rule the target already
 * has for the same selector set is replaced, so the source's styling wins for the
 * part that was picked; everything else in the target's stylesheet is untouched.
 */
function fuseSectionCss(targetCss: string, sourceCss: string, element: ElementMatch): string {
  const owns = (rule: CssRule): boolean =>
    rule.selectorText.split(',').some((selector) => {
      const parsed = parseSelector(selector);
      if (parsed === null) return false;
      if (element.id !== null && parsed.id === element.id) return true;
      return parsed.classes.some((name) => element.classes.includes(name));
    });
  const incoming = parseCssRules(sourceCss).filter(owns);
  if (incoming.length === 0) return targetCss;
  const target = parseCssRules(targetCss);
  const incomingKeys = new Map(incoming.map((rule) => [normaliseSelectors(rule.selectorText), rule]));
  const kept: string[] = [];
  for (const rule of target) {
    const replacement = incomingKeys.get(normaliseSelectors(rule.selectorText));
    if (replacement === undefined) {
      kept.push(`${rule.selectorText} {${rule.body}}`);
      continue;
    }
    kept.push(`${replacement.selectorText} {${replacement.body}}`);
    incomingKeys.delete(normaliseSelectors(rule.selectorText));
  }
  for (const rule of incomingKeys.values()) kept.push(`${rule.selectorText} {${rule.body}}`);
  return kept.join('\n');
}

export type FusionResult = {
  readonly source: PrototypeSource;
  /** Selectors the source branch does not contain, so nothing could be taken. */
  readonly missing: readonly string[];
};

/**
 * Fuses every selected part of `source` into `target`. A part the target does not
 * have is appended at the end of the body, which is the common cherry-pick case:
 * the other branch added a section this one never had.
 */
export function fusePrototypeSource(
  source: PrototypeSource,
  target: PrototypeSource,
  parts: readonly MergePart[],
): FusionResult {
  // Comments are dropped from both sides first: they carry no assertion, and a
  // comment holding a close tag would make an element's span ambiguous.
  const sourceHtml = stripComments(source.html);
  let html = stripComments(target.html);
  let css = target.css;
  const missing: string[] = [];
  for (const part of parts) {
    const from = findElement(sourceHtml, part.selector);
    if (from === null) {
      missing.push(part.selector);
      continue;
    }
    const chunk = sourceHtml.slice(from.span.start, from.span.end);
    const into = findElement(html, part.selector);
    html =
      into === null
        ? insertAtBodyEnd(html, chunk)
        : `${html.slice(0, into.span.start)}${chunk}${html.slice(into.span.end)}`;
    if (part.granularity === 'section') css = fuseSectionCss(css, source.css, from);
  }
  return { source: { html, css, js: target.js }, missing };
}
