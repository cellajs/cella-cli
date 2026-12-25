// review:unreviewed

import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { git, splitPrNumber } from '../utils/git';
import { writeOwnedFile } from '../utils/repo-files';
import { printable } from '../utils/terminal-text';

/**
 * Upstream folder holding one subfolder per breaking change: a README.md that opens with flat frontmatter, then the
 * title and a summary paragraph, plus at most one codemod (the one non-test `.ts` file) and at most one rename table
 * (`renames.json`, data the upgrade applies itself). Upstream-only: the upgrade never brings it into an app and
 * removes a copy it finds. Alignments are read from upstream commits the upgrade already fetched.
 */
export const alignmentsDir = 'cella/alignments';

/** The file an alignment folder holds its rename table in. */
export const renamesFile = 'renames.json';

/**
 * The app's record of alignments still to handle, as `{ "pending": [...], "marks": {...} }`: the upgrade adds the ones
 * that arrive with it and starts the marks over, and `cella align mark` moves an id from `pending` to `marks` with its
 * outcome. A missing file means nothing is pending, so a new app needs no seed. A pending alignment is information,
 * never a gate.
 */
export const pendingFile = 'cella/cella.alignments.json';

/** The app's drizzle migrations: a migration and its snapshot record schema history, which no alignment edits. */
const migrationsDir = 'backend/drizzle/';

/** What handling an alignment took, as `align mark --outcome` names it; `owed` is an operator step still to run. */
export const outcomes = ['nothing', 'config', 'generate', 'code', 'owed'] as const;

export type Outcome = (typeof outcomes)[number];

/** A mark since the last upgrade: its outcomes, and what the app had to do that the README did not say. */
interface AlignmentMark {
  outcome: Outcome[];
  missed?: string;
}

const markSchema = z.object({ outcome: z.array(z.enum(outcomes)), missed: z.string().optional() }) satisfies z.ZodType<AlignmentMark>;

/** The pending file's content. */
interface AlignmentsRecord {
  pending: string[];
  marks: Record<string, AlignmentMark>;
}

/** An alignment folder name: `<YYYYMMDDThhmm>-<slug>`, UTC minute precision, so ids sort chronologically. */
export const alignmentId = /^\d{8}T\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** What catches app code the change leaves behind: the typecheck, the tests the app inherits, or nothing. */
export const caughtBy = ['compiler', 'tests', 'nothing'] as const;

type CaughtBy = (typeof caughtBy)[number];

/** One alignment, as read at an upstream ref. */
export interface Alignment {
  id: string;
  /** The README's `# ` heading; the id when the README has none. */
  title: string;
  /** The paragraph under the title. */
  summary: string;
  /** Changes upstream in a way app-specific code must follow. */
  breaking: boolean;
  /** Bumped `clientCacheVersion` or shipped a lens module. */
  clientCacheBump: boolean;
  /** Null when the frontmatter names none, or a value outside {@link CaughtBy}. */
  caughtBy: CaughtBy | null;
  /** The change needs `pnpm generate`. */
  generate: boolean;
  /** Identifiers, wire fields or config keys app code may still use, matched as {@link grepAlignmentTerms} says. */
  grep: string[];
  /** Default scan roots for the codemod. */
  roots: string[];
  /** File name of the codemod inside the alignment folder, or null for a manual one. */
  codemod: string | null;
  /** The folder holds a rename table: the upgrade that brings it applies it to both sides before it merges. */
  renames: boolean;
}

/** Where an alignment came from: the upstream commit that added its README. */
interface AlignmentSource {
  commit: string;
  /** From a trailing `(#NNNN)` in the commit subject, as squash merges write it; null without one. */
  pr: number | null;
  /** Ids of the other alignments the same commit added. */
  sharedCommit: string[];
  /** Every path the commit changed. */
  changedFiles: string[];
}

/** Whether a file in an alignment folder is a codemod script: a `.ts` file that is not a test. */
export function isCodemodFile(name: string): boolean {
  return name.endsWith('.ts') && !name.endsWith('.test.ts');
}

/** A comma-separated frontmatter value as a list, empty items dropped. */
export function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Whether a path is upstream-only: the upgrade never brings it in and removes an app copy. */
export function isUpstreamOnly(filePath: string): boolean {
  return filePath === alignmentsDir || filePath.startsWith(`${alignmentsDir}/`);
}

/** The lines after the frontmatter, without HTML comment lines (a comment opens at the start of a line). */
export function bodyLines(lines: string[]): string[] {
  let inComment = false;
  return lines.filter((line) => {
    if (!inComment && !line.trimStart().startsWith('<!--')) return true;
    inComment = !line.includes('-->');
    return false;
  });
}

/** Parse an alignment README. Unreadable frontmatter values fall back to false, null or empty. */
export function parseAlignment(id: string, source: string, fileNames: string[]): Alignment {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const close = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  const meta = new Map<string, string>();
  for (const line of lines.slice(1, Math.max(close, 1))) {
    const match = /^(\w+):\s*(.*)$/.exec(line);
    if (match) meta.set(match[1], match[2].trim());
  }

  const body = bodyLines(lines.slice(close + 1)).join('\n');
  const blocks = body
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  const title = /^# (.+)$/.exec(blocks[0] ?? '')?.[1].trim();
  const summary = title && blocks[1] && !/^(#|>|[-*|]|```)/.test(blocks[1]) ? blocks[1].replace(/\s*\n\s*/g, ' ') : '';
  const caughtByValue = caughtBy.find((value) => value === meta.get('caughtBy')) ?? null;

  return {
    id,
    title: printable(title || id),
    summary: printable(summary),
    breaking: meta.get('breaking') === 'true',
    clientCacheBump: meta.get('clientCacheBump') === 'true',
    caughtBy: caughtByValue,
    generate: meta.get('generate') === 'true',
    grep: splitList(meta.get('grep')),
    roots: splitList(meta.get('roots')),
    codemod: fileNames.find(isCodemodFile) ?? null,
    renames: fileNames.includes(renamesFile),
  };
}

/** Ids of every alignment at `ref`, oldest first; empty when the ref has no alignments folder. */
export async function listAlignmentIds(cwd: string, ref: string): Promise<string[]> {
  const out = await git(['ls-tree', '--name-only', `${ref}:${alignmentsDir}`], cwd, { ignoreErrors: true });
  return out
    .split('\n')
    .filter((name) => alignmentId.test(name))
    .sort();
}

/** One alignment at `ref`, or null when its README is not there. */
export async function readAlignment(cwd: string, ref: string, id: string): Promise<Alignment | null> {
  const source = await git(['show', `${ref}:${alignmentsDir}/${id}/README.md`], cwd, { ignoreErrors: true });
  if (!source) return null;
  const files = await git(['ls-tree', '--name-only', `${ref}:${alignmentsDir}/${id}`], cwd, { ignoreErrors: true });
  return parseAlignment(id, source, files.split('\n').filter(Boolean));
}

/** Alignments upstream added between two commits: present at `to`, absent at `from`. */
export async function arrivedAlignmentIds(cwd: string, from: string, to: string): Promise<string[]> {
  const [before, after] = await Promise.all([listAlignmentIds(cwd, from), listAlignmentIds(cwd, to)]);
  const known = new Set(before);
  return after.filter((id) => !known.has(id));
}

/** The upstream commit at or before `ref` that added the alignment's README; null when git finds none. */
export async function readAlignmentSource(cwd: string, ref: string, id: string): Promise<AlignmentSource | null> {
  const out = await git(['log', '-1', '--diff-filter=A', '--format=%H%x09%s', ref, '--', `${alignmentsDir}/${id}/README.md`], cwd, {
    ignoreErrors: true,
  });
  if (!out) return null;
  const [commit, subject = ''] = out.split('\t');
  const { pr = null } = splitPrNumber(subject);

  const nulSeparated = (text: string) => text.split('\0').filter(Boolean);
  const [changed, added] = await Promise.all([
    git(['diff-tree', '--root', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', commit], cwd),
    git(['diff-tree', '--root', '--no-commit-id', '--name-only', '--diff-filter=A', '-r', '-z', commit, '--', alignmentsDir], cwd),
  ]);
  const readmeId = new RegExp(`^${alignmentsDir}/([^/]+)/README\\.md$`);
  const sharedCommit = nulSeparated(added)
    .map((path) => readmeId.exec(path)?.[1])
    .filter((other): other is string => !!other && other !== id && alignmentId.test(other))
    .sort();

  return { commit, pr, sharedCommit, changedFiles: nulSeparated(changed) };
}

/**
 * Lines in the working tree where any of `terms` occurs, limited to the files `inFiles` accepts outside
 * the app's migrations, sorted by file and line. Terms match as fixed strings. A term that starts and ends with a letter
 * or digit matches as a whole word. Any other term, such as `.results` or the prefix `onboarding_`,
 * matches anywhere, because git's `-w` would also demand a non-word character beside that edge.
 * An empty list yields no hits.
 */
export async function grepAlignmentTerms(
  cwd: string,
  terms: string[],
  inFiles: (path: string) => boolean,
): Promise<Array<{ file: string; line: number }>> {
  const isWord = (term: string) => /^[a-z0-9]/i.test(term) && /[a-z0-9]$/i.test(term);
  const matches = await Promise.all([
    grepWorkingTree(cwd, ['-F', '-w'], terms.filter(isWord), inFiles),
    grepWorkingTree(
      cwd,
      ['-F'],
      terms.filter((term) => !isWord(term)),
      inFiles,
    ),
  ]);
  const hits = new Map(matches.flat().map(({ file, line }) => [`${file}\0${line}`, { file, line }]));
  return [...hits.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/**
 * Lines in the working tree where git grep with `flags` finds any of `patterns`, with their text, limited to the files
 * `inFiles` accepts outside the app's migrations. An empty list yields no lines.
 */
export async function grepWorkingTree(
  cwd: string,
  flags: string[],
  patterns: string[],
  inFiles: (path: string) => boolean,
): Promise<Array<{ file: string; line: number; text: string }>> {
  if (patterns.length === 0) return [];
  const out = await git(['grep', '-n', '-I', ...flags, '-z', ...patterns.flatMap((pattern) => ['-e', pattern]), '--'], cwd, {
    ignoreErrors: true,
  });
  // With -z each match is `<path>\0<line>\0<text>`, one match per output line
  return out.split('\n').flatMap((match) => {
    const [file, line, ...text] = match.split('\0');
    return file && line && !file.startsWith(migrationsDir) && inFiles(file) ? [{ file, line: Number(line), text: text.join('\0') }] : [];
  });
}

/** The app's pending alignment ids and marks. A missing file is an empty record. */
export async function readAlignmentsRecord(cwd: string): Promise<AlignmentsRecord> {
  const path = join(cwd, pendingFile);
  if (!existsSync(path)) return { pending: [], marks: {} };
  const parsed: { pending?: unknown; marks?: unknown } = JSON.parse(await readFile(path, 'utf8'));
  const pending = Array.isArray(parsed.pending) ? parsed.pending.filter((id): id is string => typeof id === 'string') : [];
  const marks = Object.entries(parsed.marks ?? {}).flatMap(([id, mark]) => {
    const read = markSchema.safeParse(mark);
    return read.success ? [[id, read.data] as const] : [];
  });
  return { pending, marks: Object.fromEntries(marks) };
}

/** The app's pending alignment ids. */
export async function readPending(cwd: string): Promise<string[]> {
  return (await readAlignmentsRecord(cwd)).pending;
}

/** Write the pending ids, sorted and de-duplicated, and the marks; an empty record deletes the file. */
export async function writePending(cwd: string, ids: string[], marks: Record<string, AlignmentMark> = {}): Promise<void> {
  const path = join(cwd, pendingFile);
  const pending = [...new Set(ids)].sort();
  if (pending.length === 0 && Object.keys(marks).length === 0) {
    await rm(path, { force: true });
    return;
  }
  await writeOwnedFile(path, `${JSON.stringify({ pending, marks }, null, 2)}\n`);
}

/** One row of the outcome table an upgrade PR carries. */
export interface OutcomeRow {
  id: string;
  url?: string;
  /** The marked outcomes joined, `open` while pending. */
  outcome: string;
  missed: string;
}

/** A row per pending or marked alignment, oldest first. */
export function outcomeRows(record: AlignmentsRecord, url: (id: string) => string | undefined): OutcomeRow[] {
  const ids = [...new Set([...record.pending, ...Object.keys(record.marks)])].sort();
  return ids.map((id) => {
    const mark = record.marks[id];
    return { id, url: url(id), outcome: mark ? mark.outcome.join(', ') : 'open', missed: mark?.missed ?? '-' };
  });
}

/** The outcome table as Markdown lines; a `|`, a backslash before it or a line break in `missed` would end its cell. */
export function outcomeTable(rows: OutcomeRow[]): string[] {
  const cell = (text: string) => printable(text).replace(/\s+/g, ' ').replaceAll('\\', '\\\\').replaceAll('|', '\\|');
  return [
    '| alignment | outcome | missed |',
    '|---|---|---|',
    ...rows.map((row) => `| ${row.url ? `[${row.id}](${row.url})` : row.id} | ${row.outcome} | ${cell(row.missed)} |`),
  ];
}

/** GitHub permalink to an alignment's README at a commit, when upstream is on GitHub. */
export function alignmentUrl(upstreamGitHubUrl: string | undefined, commit: string, id: string): string | undefined {
  return upstreamGitHubUrl ? `${upstreamGitHubUrl}/blob/${commit}/${alignmentsDir}/${id}/README.md` : undefined;
}

/**
 * The info line `cella align` ends with, e.g. `alignments: 94 of 97 handled · 3 open: pnpm cella align`.
 * Analyze and upgrade print no such line: they list the alignments under their `next steps`.
 */
export function formatAlignmentsLine(total: number, open: number): string {
  const parts = [open === 0 ? `all ${total} handled` : `${Math.max(0, total - open)} of ${total} handled`];
  if (open > 0) parts.push(`${open} open: pnpm cella align`);
  return `alignments: ${parts.join(' · ')}`;
}
