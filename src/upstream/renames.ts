// review:unreviewed

import { posix } from 'node:path';
import { z } from 'zod';
import { codeText } from '../style/cast-rules';
import { fileComments, scriptExtensions } from '../style/comments';
import { moduleSpecifiers } from '../style/import-rules';
import { blankOut } from '../style/rule';
import { isGeneratedFile } from '../utils/repo-files';
import { isUpstreamOnly, pendingFile, renamesFile } from './alignments';
import { isPackageJson, manifestFile } from './managed-files';

/**
 * A rename table: word forms and whole tokens upstream renamed across code, prose and paths. It is data: the CLI's own
 * code applies it, so a table runs nothing from upstream. {@link renameText} says how each part matches.
 */
export interface RenameTable {
  /** Word forms and their replacements, in lowercase letters. */
  words: Array<[string, string]>;
  /** Whole tokens and their replacements, case-sensitive. */
  tokens: Record<string, string>;
  /** Literal terms no rename touches, in any letter case. */
  keep: string[];
  /** Path globs whose files keep their content and their name. */
  skip: string[];
  /** Path globs of JSON files whose object keys alone are renamed. */
  keysOnly: string[];
}

const word = z.string().regex(/^[a-z]+$/, 'a word is lowercase letters');
const token = z
  .string()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9_.:-]*[A-Za-z0-9])?$/, 'a token is letters, digits, _ . : and -, opening and closing with a letter or digit');
const terms = z.array(z.string().min(1)).default([]);

const tableSchema = z.strictObject({
  words: z.array(z.tuple([word, word])).default([]),
  tokens: z.record(token, token).default({}),
  keep: terms,
  skip: terms,
  keysOnly: terms,
}) satisfies z.ZodType<RenameTable>;

/** A word form or token, at the position the scan found it. */
interface Rule {
  source: string;
  target: string;
}

/** A table's sources, longest first, with the pattern that finds where one may start. */
interface Matcher {
  rules: Rule[];
  find: RegExp | null;
}

/** The matchers of a table, built once per table: its tokens, its words and each `keep` term in any letter case. */
interface TableMatchers {
  tokens: Matcher;
  words: Matcher;
  keep: RegExp[];
}

const matchers = new WeakMap<RenameTable, TableMatchers>();

function buildMatcher(pairs: Array<[string, string]>, flags: string): Matcher {
  const rules = pairs.map(([source, target]) => ({ source, target })).sort((a, b) => b.source.length - a.source.length);
  return { rules, find: rules.length > 0 ? new RegExp(rules.map((rule) => RegExp.escape(rule.source)).join('|'), flags) : null };
}

function matchersOf(table: RenameTable): TableMatchers {
  let built = matchers.get(table);
  if (!built) {
    built = {
      tokens: buildMatcher(Object.entries(table.tokens), 'g'),
      words: buildMatcher(table.words, 'gi'),
      keep: table.keep.map((term) => new RegExp(RegExp.escape(term), 'gi')),
    };
    matchers.set(table, built);
  }
  return built;
}

const isLetter = (char: string | undefined) => char !== undefined && /\p{L}/u.test(char);
const isAlphanumeric = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
const isUpper = (char: string | undefined) => char !== undefined && char !== char.toLowerCase();
const isLower = (char: string | undefined) => char !== undefined && char !== char.toUpperCase();

/** Whether a word form may start at `start`: after a non-letter, at a camelCase hump, or after an uppercase run (`YJSRejection`). */
function startsAtEdge(text: string, start: number): boolean {
  const [before, first, second] = [text[start - 1], text[start], text[start + 1]];
  if (!isLetter(before)) return true;
  return (isLower(before) && isUpper(first)) || (isUpper(before) && isUpper(first) && isLower(second));
}

/** Whether a word form may end at `end`: before a non-letter, at a camelCase hump, or before a capitalized word (`REJECTEDIds`). */
function endsAtEdge(text: string, end: number): boolean {
  const [last, after, next] = [text[end - 1], text[end], text[end + 1]];
  if (!isLetter(after)) return true;
  return (isLower(last) && isUpper(after)) || (isUpper(last) && isUpper(after) && isLower(next));
}

/** `target` in the case of `match`: lowercase as written, `Capitalized` or `UPPER`; null for a mixed-case match. */
function inCaseOf(match: string, target: string): string | null {
  if (match === match.toLowerCase()) return target;
  if (match === match.toUpperCase()) return target.toUpperCase();
  const rest = match.slice(1);
  if (rest === rest.toLowerCase()) return `${target[0].toUpperCase()}${target.slice(1)}`;
  return null;
}

/** An edit to a text: the range it replaces and what goes there. */
interface Edit {
  start: number;
  end: number;
  value: string;
}

/**
 * Scan `text` for the matcher's sources, longest first at each position, and record an edit where `accept` returns a
 * replacement for a range no mask or earlier edit holds.
 */
function scan(text: string, matcher: Matcher, covered: Uint8Array, edits: Edit[], accept: (rule: Rule, start: number) => string | null): void {
  const { find, rules } = matcher;
  if (!find) return;
  find.lastIndex = 0;
  for (let found = find.exec(text); found; found = find.exec(text)) {
    const start = found.index;
    find.lastIndex = start + 1;
    for (const rule of rules) {
      const end = start + rule.source.length;
      if (end > text.length || covered.subarray(start, end).some(Boolean)) continue;
      const value = accept(rule, start);
      if (value === null) continue;
      covered.fill(1, start, end);
      edits.push({ start, end, value });
      find.lastIndex = end;
      break;
    }
  }
}

/** Apply the keep masks, tokens and words of `table` to `text`, ignoring its path rules. */
function renameTerms(table: RenameTable, text: string): string {
  const { tokens, words, keep } = matchersOf(table);
  const covered = new Uint8Array(text.length);
  for (const term of keep) {
    for (const found of text.matchAll(term)) covered.fill(1, found.index, found.index + found[0].length);
  }
  const edits: Edit[] = [];
  scan(text, tokens, covered, edits, ({ source, target }, start) => {
    const end = start + source.length;
    return text.startsWith(source, start) && !isAlphanumeric(text[start - 1]) && !isAlphanumeric(text[end]) ? target : null;
  });
  scan(text, words, covered, edits, ({ source, target }, start) => {
    const end = start + source.length;
    const match = text.slice(start, end);
    if (!/^[A-Za-z]+$/.test(match) || match.toLowerCase() !== source) return null;
    return startsAtEdge(text, start) && endsAtEdge(text, end) ? inCaseOf(match, target) : null;
  });
  if (edits.length === 0) return text;
  edits.sort((a, b) => a.start - b.start);
  let out = '';
  let at = 0;
  for (const edit of edits) {
    out += text.slice(at, edit.start) + edit.value;
    at = edit.end;
  }
  return out + text.slice(at);
}

/** Lockfiles, by name: their content is a resolver's record of package names. */
const lockfile = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|[^/]+\.lockb?)$/;

/** Changelogs record what releases said, in the words they used then. */
const changelog = /(^|\/)changelog(\.[^/]*)?$/i;

/** pnpm's own config, which decides what an install fetches and runs. */
const installConfig = /(^|\/)(pnpm-workspace\.yaml|\.npmrc)$/;

/**
 * Whether no table renames a path, whatever it lists: git and package folders, lockfiles, pnpm's config, changelogs,
 * generated output, the alignments folder and the upgrade's own records, whose alignment ids must stay as they are.
 */
export function isRenameExempt(path: string): boolean {
  const segments = path.split('/');
  if (segments.includes('.git') || segments.includes('node_modules')) return true;
  if (lockfile.test(path) || installConfig.test(path) || changelog.test(path) || isGeneratedFile(path) || isUpstreamOnly(path)) return true;
  return path === pendingFile || path === manifestFile;
}

/** Whether `table` leaves the file at `path` alone: exempt, or under one of its `skip` globs. */
function skips(table: RenameTable, path: string): boolean {
  return isRenameExempt(path) || table.skip.some((glob) => posix.matchesGlob(path, glob));
}

/** A JSON string or bracket: a string followed by a colon is a key. */
const jsonToken = /"(?:[^"\\\n]|\\.)*"|[{}[\]]/g;

/** An open object or array: the key it is the value of, and for an object each key as renamed with its source. */
interface JsonContainer {
  key: string | null;
  keys: Map<string, string> | null;
}

/**
 * Rewrite the strings of the JSON text at `path` with `rename` and keep every other byte. `rename` gets a string without
 * its quotes, whether it is a key, and the keys of the containers around it, outermost first (null for no key).
 * @throws when the renamed keys of one object hold two equal keys from different sources
 */
function renameJsonStrings(path: string, text: string, rename: (value: string, isKey: boolean, keys: Array<string | null>) => string): string {
  const open: JsonContainer[] = [];
  let lastKey: string | null = null;
  let out = '';
  let at = 0;
  for (const found of text.matchAll(jsonToken)) {
    const [token] = found;
    if (token === '{' || token === '[') {
      open.push({ key: lastKey, keys: token === '{' ? new Map() : null });
      lastKey = null;
      continue;
    }
    if (token === '}' || token === ']') {
      open.pop();
      continue;
    }
    const end = found.index + token.length;
    const value = token.slice(1, -1);
    const isKey = /^\s*:/.test(text.slice(end, end + 64));
    const renamed = rename(
      value,
      isKey,
      open.map((container) => container.key),
    );
    lastKey = isKey ? value : null;
    const keys = isKey ? open.at(-1)?.keys : undefined;
    const earlier = keys?.get(renamed);
    if (earlier !== undefined && earlier !== value) {
      throw new Error(`${path}: the word renames give one object two "${renamed}" keys, from "${earlier}" and "${value}": keep one, then rerun`);
    }
    keys?.set(renamed, value);
    if (renamed === value) continue;
    out += `${text.slice(at, found.index)}"${renamed}"`;
    at = end;
  }
  return out + text.slice(at);
}

/** Whether a JSON string is the value of a top-level `scripts` entry in a package.json. */
const isScriptValue = (isKey: boolean, keys: Array<string | null>) => !isKey && keys.length === 2 && keys[0] === null && keys[1] === 'scripts';

/**
 * The text of the file at `path` with `table` applied. `keep` terms are masked first, in any letter case; a token is
 * replaced where the characters around it are not letters or digits, and wins over a word; a word form matches in any
 * case at a subword edge (the edge of a word, `_`, `-`, `.`, a digit or a camelCase hump), longest form first, and its
 * replacement keeps the case of the match (`rejected`, `Rejected`, `REJECTED`). A skipped path and a binary text (a NUL
 * byte) stay as they are; a package.json has its script values renamed and nothing else, so no dependency or package
 * name changes; a `keysOnly` JSON file has its object keys renamed and nothing else.
 * @throws when a `keysOnly` file would hold two equal keys in one object
 */
export function renameText(table: RenameTable, path: string, text: string): string {
  if (skips(table, path) || text.includes('\0')) return text;
  if (isPackageJson(path))
    return renameJsonStrings(path, text, (value, isKey, keys) => (isScriptValue(isKey, keys) ? renameTerms(table, value) : value));
  if (!table.keysOnly.some((glob) => posix.matchesGlob(path, glob))) return renameTerms(table, text);
  return renameJsonStrings(path, text, (value, isKey) => (isKey ? renameTerms(table, value) : value));
}

/** Where `table` moves the file at `path`: its folder and file names renamed as words and tokens; a skipped path stays. */
export function renamePath(table: RenameTable, path: string): string {
  return skips(table, path) ? path : renameTerms(table, path);
}

/** A file the tables apply to: its text when it is text and may hold a term, and whether it stays as it is (a submodule, an `unrelated` path). */
export interface RenameInput {
  path: string;
  text?: string;
  fixed?: boolean;
}

/** A name a rename turned into a name its file already held, with the file's path after any move. */
export interface JoinedName {
  path: string;
  from: string;
  to: string;
}

/**
 * What applying tables to a set of files changes: new texts by the file's path before any move, and the moves. The
 * last two lists hold what a person reads by hand, by the path after any move.
 */
export interface RenamePlan {
  texts: Map<string, string>;
  moves: Array<[from: string, to: string]>;
  /** Names a rename joined to a name of the same script or SQL file, each pair once per file */
  joined: JoinedName[];
  /** The names a rename would have joined in the files left with the text they had ({@link planRenames}) */
  unapplied: JoinedName[];
  /** Changed files named `*-db.ts`, whose Drizzle tables hold names a database stores */
  tableFiles: string[];
}

/** Extensions of the files the joined-name check reads: the scripts `cella style` parses, and SQL. */
const codeExtensions = new Set([...scriptExtensions, '.sql']);

const identifier = /[A-Za-z_$][A-Za-z0-9_$]*/g;

/** A script with its comments and module specifiers blanked, each other character left at its offset. */
function withoutPaths(path: string, source: string): string {
  const ranges = [...fileComments(path, source), ...moduleSpecifiers(path, source)];
  return ranges.reduce((text, { offset, end }) => text.slice(0, offset) + blankOut(text.slice(offset, end)) + text.slice(end), source);
}

/**
 * Where a rename turned a name of `before` into one it already held. The words of a script's comment or import path are
 * no names and join nothing; those of any other string are, since a key, a `case` label or a union member may be one.
 */
function joinedNames(path: string, before: string, after: string): JoinedName[] {
  const joined = joinedIdentifiers(path, before, after);
  // Only a script whose words join anywhere is parsed
  if (joined.length === 0 || !scriptExtensions.has(posix.extname(path))) return joined;
  return joinedIdentifiers(path, withoutPaths(path, before), withoutPaths(path, after));
}

/** SQL's comments and strings, a backslash escape in an `E'...'` string included, in one pattern: a quote in a comment opens no string. */
const sqlNonCode = /\/\*[\s\S]*?\*\/|--[^\n]*|\b[eE]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'/g;

/** The part of {@link joinedNames} between two names of the code itself, outside every string and comment: there the rename breaks the file. */
function joinedInCode(path: string, before: string, after: string): JoinedName[] {
  const code = (source: string) => (posix.extname(path) === '.sql' ? source.replace(sqlNonCode, blankOut) : codeText(path, source));
  return joinedIdentifiers(path, code(before), code(after));
}

/**
 * Where an identifier of `before` became one `before` already held, each pair once. A rename keeps every line break, so
 * the identifiers of a changed line pair up by position; a line whose count differs (a token rename that adds a `-` or
 * `.`) pairs none.
 */
function joinedIdentifiers(path: string, before: string, after: string): JoinedName[] {
  const held = new Set(before.match(identifier));
  const afterLines = after.split('\n');
  const joined = new Map<string, JoinedName>();
  for (const [at, line] of before.split('\n').entries()) {
    if (line === afterLines[at]) continue;
    const [olds, news] = [line.match(identifier) ?? [], afterLines[at].match(identifier) ?? []];
    if (olds.length !== news.length) continue;
    for (const [index, from] of olds.entries()) {
      const to = news[index];
      if (to !== from && held.has(to)) joined.set(`${from} ${to}`, { path, from, to });
    }
  }
  return [...joined.values()];
}

/** One key for names a case-insensitive disk stores as one. */
const caseKey = (path: string) => path.normalize('NFC').toLowerCase();

/** Whether a repository may hold a file at `path`: no segment is empty, `.`, `..` or `.git` in any letter case. */
export function isRepositoryPath(path: string): boolean {
  return path.split('/').every((segment) => !['', '.', '..', '.git'].includes(segment.toLowerCase()));
}

/**
 * Apply `tables` in order to every file of `files`: a later table reads the path an earlier one gave. A file that is
 * `appAdded` keeps its text where a rename would join two names of its code, and still moves: other files name its path.
 * @throws listing the paths the tables move to a segment no repository file may have ({@link isRepositoryPath}), or map
 * to one path, in letter case or as a file and a folder, where one of them moved
 */
export function planRenames(tables: RenameTable[], files: RenameInput[], appAdded: (path: string) => boolean = () => false): RenamePlan {
  const plan: RenamePlan = { texts: new Map(), moves: [], joined: [], unapplied: [], tableFiles: [] };
  const sourcesByKey = new Map<string, string[]>();
  const targets = new Map<string, string>();
  for (const file of files) {
    let [path, text] = [file.path, file.text];
    for (const table of tables) {
      if (file.fixed) break;
      if (text !== undefined) text = renameText(table, path, text);
      path = renamePath(table, path);
    }
    if (text !== undefined && file.text !== undefined && text !== file.text) {
      const joined = codeExtensions.has(posix.extname(path)) ? joinedNames(path, file.text, text) : [];
      const breaking = joined.length > 0 && appAdded(file.path) ? joinedInCode(path, file.text, text) : [];
      if (breaking.length > 0) plan.unapplied.push(...breaking);
      else {
        plan.texts.set(file.path, text);
        plan.joined.push(...joined);
        if (path.endsWith('-db.ts')) plan.tableFiles.push(path);
      }
    }
    if (path !== file.path) plan.moves.push([file.path, path]);
    sourcesByKey.set(caseKey(path), [...(sourcesByKey.get(caseKey(path)) ?? []), file.path]);
    targets.set(file.path, path);
  }

  const outside = plan.moves.filter(([, to]) => !isRepositoryPath(to));
  if (outside.length > 0) {
    const list = outside.map(([from, to]) => `${from} → ${to}`).join('\n  ');
    throw new Error(`the word renames move a path to an empty, ., .. or .git segment, which no repository file may have:\n  ${list}`);
  }

  const moved = new Set(plan.moves.map(([from]) => from));
  const clashes = [...sourcesByKey.values()].filter((sources) => sources.length > 1 && sources.some((source) => moved.has(source)));
  const folders = new Map<string, string>();
  for (const [source, target] of targets) {
    for (let at = target.indexOf('/'); at !== -1; at = target.indexOf('/', at + 1)) folders.set(caseKey(target.slice(0, at)), source);
  }
  for (const [source, target] of targets) {
    const inside = folders.get(caseKey(target));
    if (inside !== undefined && (moved.has(source) || moved.has(inside))) clashes.push([source, inside]);
  }
  if (clashes.length > 0) {
    const list = clashes.map((sources) => `${sources.join(' and ')} → ${targets.get(sources[0])}`).join('\n  ');
    throw new Error(`the word renames map more than one path to one path: rename or remove one of each, then rerun.\n  ${list}`);
  }
  return plan;
}

/** A file's bytes as text, or undefined for a binary (a NUL byte) or one that is not UTF-8, which no rename reads. */
export function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  const text = Buffer.from(bytes).toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) ? text : undefined;
}

/** Each target with the forms a rename writes it in: a table is idempotent only when it leaves them all alone. */
function targetForms(table: RenameTable): Map<string, string[]> {
  const capitalized = (target: string) => `${target[0].toUpperCase()}${target.slice(1)}`;
  const forms = new Map(table.words.map(([, target]) => [target, [target, capitalized(target), target.toUpperCase()]]));
  for (const target of Object.values(table.tokens)) forms.set(target, [target]);
  return forms;
}

/**
 * Check a `renames.json` source: its shape, no source listed twice, mapped to itself or to itself in another letter
 * case, no target that holds a source form and no token source that holds a word target, since applying a table twice
 * must change nothing.
 * @returns the table, or the problems found
 */
export function checkRenameTable(source: string): { table: RenameTable; errors: [] } | { table: null; errors: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch (error) {
    return { table: null, errors: [`${renamesFile} is not JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const parsed = tableSchema.safeParse(raw);
  if (!parsed.success) {
    return { table: null, errors: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'table'}: ${issue.message}`) };
  }
  const table = parsed.data;
  const errors: string[] = [];
  const sources = table.words.map(([source]) => source);
  for (const source of new Set(sources.filter((source, index) => sources.indexOf(source) !== index))) {
    errors.push(`words: '${source}' is listed twice`);
  }
  for (const [source, target] of [...table.words, ...Object.entries(table.tokens)]) {
    if (source === target) errors.push(`'${source}' maps to itself`);
    else if (source.toLowerCase() === target.toLowerCase()) errors.push(`'${source}' and '${target}' differ only in letter case`);
  }
  for (const [target, forms] of targetForms(table)) {
    if (forms.some((form) => renameTerms(table, form) !== form))
      errors.push(`target '${target}' holds a source form: a second run would rename it again`);
  }
  // A word target at a subword edge of a token's source: a word rename can write that token, which a second run renames
  const wordTargets: RenameTable = { words: table.words.map(([, target]) => [target, 'x']), tokens: {}, keep: [], skip: [], keysOnly: [] };
  for (const source of Object.keys(table.tokens)) {
    if (renameTerms(wordTargets, source) !== source) errors.push(`token '${source}' holds a word target: a second run would rename it`);
  }
  return errors.length > 0 ? { table: null, errors } : { table, errors: [] };
}

/**
 * Parse a `renames.json` source.
 * @throws listing every problem {@link checkRenameTable} finds
 */
export function parseRenameTable(source: string): RenameTable {
  const { table, errors } = checkRenameTable(source);
  if (!table) throw new Error(errors.join('\n'));
  return table;
}
