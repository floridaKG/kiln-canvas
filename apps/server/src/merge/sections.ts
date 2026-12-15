import ts from 'typescript';
import type { PrototypeSection, PrototypeSource } from '@kiln/protocol';

/**
 * Sections of a prototype's TSX, found by parsing it with the same compiler the build
 * uses. The rule is deliberately narrow and stated once, in the protocol type: the
 * sections are the JSX elements directly inside the root element the default-exported
 * component returns, keyed by `id`, then `data-section`, then `<tag>#<n>`.
 *
 * A parse that finds no component or no JSX root yields no sections rather than an
 * error: a prototype is allowed to be plain JavaScript, and a client showing an empty
 * section list is honest about that.
 */

export type SectionSlice = PrototypeSection & {
  /** The section's own source text, exactly as it appears in the revision. */
  readonly text: string;
  /** The import statements the section's file declares, verbatim. */
  readonly imports: readonly string[];
};

type Parsed = {
  readonly sections: readonly SectionSlice[];
  readonly imports: readonly string[];
};

function attributeText(node: ts.JsxOpeningLikeElement, name: string): string | null {
  for (const attribute of node.attributes.properties) {
    if (!ts.isJsxAttribute(attribute) || attribute.name.getText() !== name) continue;
    const initializer = attribute.initializer;
    if (initializer === undefined) return null;
    if (ts.isStringLiteral(initializer)) return initializer.text;
    return initializer.getText();
  }
  return null;
}

function firstTextOf(node: ts.JsxElement): string | null {
  for (const child of node.children) {
    if (!ts.isJsxText(child)) continue;
    const text = child.text.replace(/\s+/g, ' ').trim();
    if (text.length > 0) return text;
  }
  return null;
}

function isJsxElementNode(node: ts.Node): node is ts.JsxElement | ts.JsxSelfClosingElement {
  return ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
}

function openingOf(node: ts.JsxElement | ts.JsxSelfClosingElement): ts.JsxOpeningLikeElement {
  return ts.isJsxElement(node) ? node.openingElement : node;
}

function tagOf(node: ts.JsxElement | ts.JsxSelfClosingElement): string {
  return openingOf(node).tagName.getText();
}

/** The JSX the default export returns: the only place sections are looked for. */
function rootJsxOf(file: ts.SourceFile): ts.JsxElement | ts.JsxSelfClosingElement | null {
  let found: ts.JsxElement | ts.JsxSelfClosingElement | null = null;
  const consider = (node: ts.Node, returned: boolean): void => {
    if (found !== null) return;
    if (returned && isJsxElementNode(node)) {
      found = node;
      return;
    }
    ts.forEachChild(node, (child) => consider(child, returned));
  };
  for (const statement of file.statements) {
    const exported =
      ts.isExportAssignment(statement) ||
      (ts.isFunctionDeclaration(statement) && statement.modifiers?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword || modifier.kind === ts.SyntaxKind.ExportKeyword,
      ) === true) ||
      (ts.isVariableStatement(statement) && statement.modifiers?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      ) === true);
    if (!exported) continue;
    // Only a `return <jsx>` counts, so a component that returns a variable is not
    // silently treated as a root.
    const walk = (node: ts.Node): void => {
      if (found !== null) return;
      if (ts.isReturnStatement(node) && node.expression !== undefined) {
        let expression = node.expression;
        while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
        if (isJsxElementNode(expression)) {
          found = expression;
          return;
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(statement);
    if (found !== null) break;
  }
  return found;
}

function importsOf(file: ts.SourceFile): string[] {
  const imports: string[] = [];
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) imports.push(statement.getText(file));
  }
  return imports;
}

export function parseSections(tsx: string): Parsed {
  const file = ts.createSourceFile('prototype.tsx', tsx, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const imports = importsOf(file);
  const root = rootJsxOf(file);
  if (root === null) return { sections: [], imports };
  const children = ts.isJsxElement(root) ? root.children : [];
  const sections: SectionSlice[] = [];
  let ordinal = 0;
  for (const child of children) {
    if (!isJsxElementNode(child)) continue;
    ordinal += 1;
    const opening = openingOf(child);
    const tag = tagOf(child);
    const key = attributeText(opening, 'id') ?? attributeText(opening, 'data-section') ?? `${tag}#${ordinal}`;
    const label =
      attributeText(opening, 'aria-label') ??
      attributeText(opening, 'data-label') ??
      (ts.isJsxElement(child) ? firstTextOf(child) : null) ??
      key;
    const start = file.getLineAndCharacterOfPosition(child.getStart(file));
    const end = file.getLineAndCharacterOfPosition(child.getEnd());
    sections.push({
      key,
      label: label.slice(0, 200),
      startLine: start.line + 1,
      endLine: end.line + 1,
      text: child.getText(file),
      imports,
    });
  }
  return { sections, imports };
}

/**
 * The section index a client reads: keys, labels and line ranges, nothing else. The
 * authority adds the object and revision ids, because it is the one that knows them.
 */
export function sectionIndexOf(tsx: string): PrototypeSection[] {
  return parseSections(tsx).sections.map(({ key, label, startLine, endLine }) => ({
    key,
    label,
    startLine,
    endLine,
  }));
}

export type ComposeRefusal =
  | { readonly kind: 'unknown-section'; readonly reason: string }
  | { readonly kind: 'duplicate-section'; readonly reason: string };

export type ComposeInput = {
  readonly parts: readonly {
    readonly fromBranchId: string;
    readonly revisionId: string;
    readonly sectionKeys: readonly string[];
    readonly tsx: string;
  }[];
  readonly frame: PrototypeSource;
};

export type ComposeOutput =
  | {
      readonly ok: true;
      readonly source: PrototypeSource;
      readonly sections: readonly { key: string; fromBranchId: string; revisionId: string }[];
    }
  | { readonly ok: false; readonly refusal: ComposeRefusal };

/**
 * Splice the chosen sections, in the order given, into one candidate.
 *
 * The frame — the first part's revision — supplies the imports and the HTML/CSS; the
 * component shell is rebuilt from scratch so the output depends on the section list and
 * nothing else. That is what makes two composes of one list byte-identical: no
 * timestamps, no ordering from a map, no formatting that depends on where a section
 * used to sit.
 */
export function composeSections(input: ComposeInput): ComposeOutput {
  const imports: string[] = [];
  const seenKeys = new Map<string, string>();
  const chosen: { key: string; fromBranchId: string; revisionId: string; text: string }[] = [];

  for (const part of input.parts) {
    const parsed = parseSections(part.tsx);
    for (const line of parsed.imports) {
      if (!imports.includes(line)) imports.push(line);
    }
    for (const key of part.sectionKeys) {
      const section = parsed.sections.find((candidate) => candidate.key === key);
      if (section === undefined) {
        return {
          ok: false,
          refusal: {
            kind: 'unknown-section',
            reason: `revision ${part.revisionId} has no section "${key}" (it has ${parsed.sections
              .map((candidate) => candidate.key)
              .join(', ') || 'none'})`,
          },
        };
      }
      const previous = seenKeys.get(key);
      if (previous !== undefined) {
        return {
          ok: false,
          refusal: {
            kind: 'duplicate-section',
            reason: `section "${key}" was asked for from both ${previous} and ${part.fromBranchId}`,
          },
        };
      }
      seenKeys.set(key, part.fromBranchId);
      chosen.push({ key, fromBranchId: part.fromBranchId, revisionId: part.revisionId, text: section.text });
    }
  }

  const body = chosen
    .map((section) =>
      section.text
        .split('\n')
        .map((line) => `      ${line}`)
        .join('\n'),
    )
    .join('\n');
  const js = [
    ...imports,
    '',
    'export default function ComposedPrototype() {',
    '  return (',
    '    <main className="kiln-composed">',
    body,
    '    </main>',
    '  );',
    '}',
    '',
  ].join('\n');
  return {
    ok: true,
    source: { html: input.frame.html, css: input.frame.css, js },
    sections: chosen.map(({ key, fromBranchId, revisionId }) => ({ key, fromBranchId, revisionId })),
  };
}
