// review:unreviewed

import { basename } from 'node:path';
import ts from '@typescript/typescript6';
import { fileComments } from './comments';
import { type Finding, lineColumn, parseSource, type Rule } from './rule';

/** A cast that a template helper replaces. */
interface CastRule {
  id: string;
  /** Matched in the code, its comments and literal text blanked. */
  pattern: RegExp;
  /** The replacement, printed after the matched cast. */
  message: string;
  /** Names of the files that define the replacement. */
  exemptNames?: string[];
  /** Narrows the TypeScript files the rule reads. */
  reads?: (file: string) => boolean;
  /** A comment on the line of the cast, the line above it or the line above its statement passes it. */
  passesWithComment?: true;
}

/** An argument list of up to three nested parentheses. */
const callArguments = String.raw`\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)`;

const isTestFile = (file: string) => /\.test\.tsx?$/.test(file) || /(?:^|\/)tests\//.test(file);

/** Code that runs in a service or the browser: a test, a story and a build script read JSON of their own with a cast. */
const isShippedSource = (file: string) => /(?:^|\/)src\//.test(file) && !isTestFile(file) && !/\.stories\.tsx?$/.test(file);

/** The cast rules; each gets its line in the README. */
const castTable: CastRule[] = [
  {
    id: 'json-parse-cast',
    pattern: new RegExp(String.raw`\bJSON\.parse${callArguments}\s*as\b`),
    message: 'parse through parseJson with a schema or a guard',
    exemptNames: ['parse-json.ts'],
    reads: isShippedSource,
  },
  {
    id: 'record-cast',
    pattern: /\bas\s+Record<\s*string\s*,\s*unknown\s*>/,
    message: 'use isRecord or asRecord',
    exemptNames: ['as-record.ts'],
    reads: (file) => !isTestFile(file),
  },
  {
    id: 'css-properties-cast',
    pattern: /\bas\s+(?:React\.)?CSSProperties\b/,
    message: 'drop the cast: css-custom-properties.d.ts types the custom properties of a style object',
  },
  {
    id: 'object-keys-cast',
    pattern: new RegExp(String.raw`\bObject\.(?:keys|entries)${callArguments}\s*as\b`),
    message: 'use objectKeys or objectEntries',
    exemptNames: ['object-keys.ts'],
  },
  {
    id: 'i18n-key-cast',
    pattern: /\bi18nKey=\{[^{}]*\bas\s+never\s*\}/,
    message: 'use the KeyedTrans component',
    exemptNames: ['keyed-trans.tsx', 'named-text.tsx'],
  },
  {
    id: 'test-cast',
    pattern: /\bas\s+(?:never\b|unknown\s+as\b)|\.json\(\)\)?\s*as\b/,
    message:
      'say in a comment why the cast is needed, or build the value with a fixture; take a response body from call(), a zod.gen schema or isRecord',
    reads: isTestFile,
    passesWithComment: true,
  },
  {
    id: 'keyof-object-cast',
    pattern: /\bas\s+keyof\s+object\b/,
    message: 'narrow the object with isRecord: keyof object is never and unchecks the read',
  },
];

const literalKinds = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.JsxText,
]);

let lastCode: { file: string; source: string; text: string } | undefined;

/** `source` with its comments and the text of its strings, templates and JSX text blanked; the rules of one file share it. */
export function codeText(file: string, source: string): string {
  if (lastCode?.file === file && lastCode.source === source) return lastCode.text;
  const sourceFile = parseSource(file, source);
  const ranges = fileComments(file, source).map(({ offset, end }) => [offset, end]);
  sourceFile.forEachChild(function visit(node) {
    if (literalKinds.has(node.kind)) ranges.push([node.getStart(sourceFile), node.end]);
    else node.forEachChild(visit);
  });
  const chars = source.split('');
  for (const [start, end] of ranges) for (let i = start; i < end; i++) if (chars[i] !== '\n') chars[i] = ' ';
  lastCode = { file, source, text: chars.join('') };
  return lastCode.text;
}

/** The lines a comment of the file covers. */
function commentLines(file: string, source: string): Set<number> {
  const lines = new Set<number>();
  for (const { offset, end } of fileComments(file, source)) {
    for (let line = lineColumn(source, offset).line; line <= lineColumn(source, end).line; line++) lines.add(line);
  }
  return lines;
}

/** The first line of the innermost statement that holds `offset`. */
function statementLine(file: string, source: string, offset: number): number {
  const sourceFile = parseSource(file, source);
  let statement: ts.Node = sourceFile;
  sourceFile.forEachChild(function visit(node) {
    if (node.getStart(sourceFile) > offset || node.end <= offset) return;
    if (ts.isStatement(node)) statement = node;
    node.forEachChild(visit);
  });
  return lineColumn(source, statement.getStart(sourceFile)).line;
}

/** A finding for every match of `rule` in the code of `file`, its argument lists printed as `(...)`. */
function castFindings(rule: CastRule, file: string, source: string): Finding[] {
  if (!/\bas\s/.test(source)) return [];
  const commented = rule.passesWithComment ? commentLines(file, source) : undefined;
  return [...codeText(file, source).matchAll(new RegExp(rule.pattern.source, 'g'))].flatMap((match) => {
    const at = lineColumn(source, match.index);
    if (commented && [at.line, at.line - 1, statementLine(file, source, match.index) - 1].some((line) => commented.has(line))) return [];
    const term = source
      .slice(match.index, match.index + match[0].length)
      .replace(/\(.*\)/s, '(...)')
      .replace(/\s+/g, ' ');
    return [{ file, ...at, rule: rule.id, term, message: rule.message }];
  });
}

/** The cast rules, read in TypeScript outside alignments, whose codemods run with Node built-ins alone. */
export const castRules: Rule[] = castTable.map((rule) => ({
  id: rule.id,
  reads: (file) =>
    /\.tsx?$/.test(file) && !file.startsWith('cella/alignments/') && !rule.exemptNames?.includes(basename(file)) && (rule.reads?.(file) ?? true),
  changedLines: true,
  check: (file, source) => castFindings(rule, file, source),
}));
