// review:unreviewed

import { basename, extname } from 'node:path';
import ts from '@typescript/typescript6';
import { isGeneratedFile } from '../utils/repo-files';
import { blankOut, parseSource } from './rule';

/** One comment of a source file, with its delimiters. */
export interface Comment {
  /** Offset of the comment's first character in the file. */
  offset: number;
  /** Offset just past its last character. */
  end: number;
  text: string;
}

/** Extensions of the script files, whose comments come from the TypeScript parse. */
export const scriptExtensions = new Set(['.cjs', '.js', '.jsx', '.mjs', '.ts', '.tsx']);
const sourceExtensions = new Set([...scriptExtensions, '.css', '.json', '.jsonc', '.scss', '.sql', '.yaml', '.yml']);

/** Source files whose comments the rules read: migrations, the alignment folders and generated code are history. */
export function isCommentSource(file: string): boolean {
  if (['backend/drizzle/', 'cella/alignments/'].some((prefix) => file.startsWith(prefix)) || isGeneratedFile(file)) return false;
  const name = basename(file);
  return sourceExtensions.has(extname(name)) || name.startsWith('Dockerfile') || name === 'Caddyfile' || name.startsWith('.env');
}

/**
 * Comments at every token boundary, which reaches the ones after an opening bracket, in an empty JSX expression and
 * before a `.` that starts a line too: every comment trails a token on its line or leads the token after a line break.
 */
function scriptComments(file: string, source: string): Comment[] {
  const sourceFile = parseSource(file, source);
  const comments = new Map<number, Comment>();
  const add = (ranges: readonly ts.CommentRange[] | undefined) => {
    for (const { pos, end } of ranges ?? []) comments.set(pos, { offset: pos, end, text: source.slice(pos, end) });
  };
  const visit = (node: ts.Node) => {
    if (ts.isJSDoc(node)) return;
    const children = node.getChildren(sourceFile);
    if (children.length === 0) {
      add(ts.getLeadingCommentRanges(source, node.pos));
      add(ts.getTrailingCommentRanges(source, node.end));
    }
    for (const child of children) visit(child);
  };
  visit(sourceFile);
  return [...comments.values()].sort((a, b) => a.offset - b.offset);
}

function jsoncComments(source: string): Comment[] {
  const comments: Comment[] = [];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '"') {
      for (i++; i < source.length; i++) {
        if (source[i] === '\\') i++;
        else if (source[i] === '"') break;
      }
      continue;
    }
    if (source[i] !== '/' || (source[i + 1] !== '/' && source[i + 1] !== '*')) continue;

    const start = i;
    if (source[++i] === '/') {
      while (i + 1 < source.length && source[i + 1] !== '\n') i++;
    } else {
      while (i + 1 < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      if (i + 1 < source.length) i++;
    }
    comments.push({ offset: start, end: i + 1, text: source.slice(start, i + 1) });
  }
  return comments;
}

/** Index of the `#` that opens a comment on a YAML line, or -1; `#` inside a quoted scalar or a word is text. */
function commentHash(line: string): number {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === '\\' && quote === '"') i++;
      else if (char === quote && quote === "'" && line[i + 1] === "'") i++;
      else if (char === quote) quote = '';
    } else if ((char === '"' || char === "'") && /^$|[\s[{,]$/.test(line.slice(0, i))) {
      quote = char;
    } else if (char === '#' && (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')) {
      return i;
    }
  }
  return -1;
}

/** Comments after a YAML value, outside block scalars, whose lines hold text in another language. */
function yamlTrailingComments(source: string): Comment[] {
  const comments: Comment[] = [];
  let offset = 0;
  let blockIndent = -1;
  for (const line of source.split('\n')) {
    const indent = line.length - line.trimStart().length;
    if (blockIndent < 0 || (line.trim() && indent <= blockIndent)) {
      const hash = commentHash(line);
      const value = hash < 0 ? line : line.slice(0, hash);
      if (hash >= 0 && value.trim()) {
        comments.push({ offset: offset + hash, end: offset + line.length, text: line.slice(hash) });
      }
      blockIndent = value.trim() && /(?:^|\s)[|>][0-9+-]*\s*$/.test(value) ? indent : -1;
    }
    offset += line.length + 1;
  }
  return comments;
}

/**
 * The comments of a source file: the TypeScript parse for scripts, a string-aware scanner for JSONC, block comments for
 * CSS and SCSS, block then line comments for SQL, and `#` lines for YAML (with the comments after a value, in document
 * order), Dockerfile, Caddyfile and env files. JSON has none.
 */
function sourceComments(file: string, source: string): Comment[] {
  const extension = extname(file);
  if (scriptExtensions.has(extension)) return scriptComments(file, source);
  if (extension === '.jsonc') return jsoncComments(source);
  if (extension === '.json') return [];
  const patterns =
    extension === '.css' || extension === '.scss'
      ? [/\/\*[\s\S]*?\*\//g]
      : extension === '.sql'
        ? [/\/\*[\s\S]*?\*\//g, /--[^\n]*/g]
        : [/^[\t ]*#[^\n]*/gm];
  const comments = patterns.flatMap((pattern) =>
    [...source.matchAll(pattern)].map((match) => ({
      offset: match.index,
      end: match.index + match[0].length,
      text: match[0],
    })),
  );
  if (extension !== '.yaml' && extension !== '.yml') return comments;
  return [...comments, ...yamlTrailingComments(source)].sort((a, b) => a.offset - b.offset);
}

/** Joins runs of `//` comments on consecutive lines: a sentence wrapped over them reads whole. */
function groupedComments(comments: Comment[], source: string): Comment[] {
  const groups: Comment[] = [];
  for (const comment of comments) {
    const previous = groups.at(-1);
    if (comment.text.startsWith('//') && previous?.text.startsWith('//') && /^[\t ]*\r?\n[\t ]*$/.test(source.slice(previous.end, comment.offset))) {
      previous.end = comment.end;
      previous.text = source.slice(previous.offset, comment.end);
      continue;
    }
    groups.push({ ...comment });
  }
  return groups;
}

let lastComments: { file: string; source: string; comments: Comment[] } | undefined;

/** The comments of one source file, `//` runs joined; the rules of one file share them. */
export function fileComments(file: string, source: string): Comment[] {
  if (lastComments?.file !== file || lastComments.source !== source) {
    lastComments = { file, source, comments: groupedComments(sourceComments(file, source), source) };
  }
  return lastComments.comments;
}

const literalKinds = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.JsxText,
]);

let lastCode: { file: string; source: string; text: string } | undefined;

/** SQL's comments and string literals, in one pattern: a quote in a comment opens no string, and `--` in a string no comment. */
const sqlNonCode = /\/\*[\s\S]*?\*\/|--[^\n]*|'(?:[^']|'')*'/g;

/**
 * The code of a script or SQL file: `source` with its comments and the text of its strings, templates and JSX text
 * blanked, each character left at its offset. The rules of one file share it.
 */
export function codeText(file: string, source: string): string {
  if (lastCode?.file === file && lastCode.source === source) return lastCode.text;
  if (extname(file) === '.sql') return source.replace(sqlNonCode, blankOut);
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
