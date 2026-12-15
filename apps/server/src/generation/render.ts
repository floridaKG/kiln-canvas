import type { PrototypeSource } from '@kiln/protocol';

/**
 * Variant parameters are substituted into `{{name}}` placeholders in the prototype
 * source. That is the whole contract between a racing parameter set and the source
 * it produces: no template engine, no evaluation of caller-supplied code.
 */
export function renderSource(
  source: PrototypeSource,
  params: Readonly<Record<string, string | number | boolean>>,
): PrototypeSource {
  const render = (text: string): string =>
    text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (placeholder: string, name: string) => {
      const value = params[name];
      return value === undefined ? placeholder : String(value);
    });
  return { html: render(source.html), css: render(source.css), js: render(source.js) };
}

/** Every `{{name}}` placeholder the source contains, in first-seen order. */
export function placeholdersIn(source: PrototypeSource): string[] {
  const names = new Set<string>();
  for (const text of [source.html, source.css, source.js]) {
    for (const match of text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) {
      const name = match[1];
      if (name !== undefined) names.add(name);
    }
  }
  return [...names];
}
