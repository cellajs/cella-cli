// review:unreviewed

import { createHash } from 'node:crypto';
import { basename, extname } from 'node:path';

type CommentStyle = readonly [open: string, close: string];

/** Comment opener and closer per file extension; a file of any other kind carries no review line. */
const commentStyles: Partial<Record<string, CommentStyle>> = {
  '.ts': ['//', ''],
  '.tsx': ['//', ''],
  '.js': ['//', ''],
  '.mjs': ['//', ''],
  '.cjs': ['//', ''],
  '.jsonc': ['//', ''],
  '.css': ['/*', ' */'],
  '.md': ['<!--', ' -->'],
  '.mdx': ['{/*', ' */}'],
  '.sql': ['--', ''],
  '.yml': ['#', ''],
  '.yaml': ['#', ''],
  '.sh': ['#', ''],
};

/** Comment opener and closer of a kind known by its file name, with no extension `commentStyles` holds. */
const namedStyles = new Map<string, CommentStyle>([
  ['Dockerfile', ['#', '']],
  ['.env.example', ['#', '']],
]);

// BuildKit reads a parser directive only above a Dockerfile's first comment.
const dockerDirective = /^#\s*(syntax|escape|check)\s*=/i;

const styleOf = (file: string) => namedStyles.get(basename(file)) ?? commentStyles[extname(file)];

/** A reviewable file's comment opener and closer. */
function commentStyle(file: string): CommentStyle {
  const style = styleOf(file);
  if (!style) throw new Error(`${file} takes no review line`);
  return style;
}

// Biome's import organizer sets a blank line under a leading comment: the line is written that way at once.
const blankLineAfter = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);

// A generator rewrites these files and would drop the line on its next run.
const generated = [
  /^sdk\/gen\//,
  /\.gen\.[a-z]+$/,
  /^backend\/drizzle\//,
  /(^|\/)CHANGELOG\.md$/,
  /^pnpm-lock\.yaml$/,
  /^shared\/config\/config\.template\.ts$/,
  // A recording a test compares and `vitest -u` rewrites
  /\.expected\.[a-z]+$/,
];

export const reviewStatuses = ['unreviewed', 'partly', 'reviewed'];

const markPattern =
  /^review:(?<status>[a-z]+)(?: by:(?<reviewers>[\w-]+(?:,[\w-]+)*))?(?: \((?<date>\d{4}-\d{2}-\d{2}), (?<fingerprint>[0-9a-f]{8})\))?$/;

/** The form of CLI 0.16, which `pnpm check` and the commit hook rewrite; it goes once no app's files hold it. */
const oldMarkPattern =
  /^review(?::(?<reviewers>[\w-]+(?:,[\w-]+)*))? status:(?<status>[a-z]+)(?: \((?<date>\d{4}-\d{2}-\d{2}), (?<fingerprint>[0-9a-f]{8})\))?$/;

/** The README block the commit hook rewrites with the review count; the fingerprint leaves it out. */
export const countMarkers = { start: '<!-- review-count -->', end: '<!-- /review-count -->' };

/** A review line's fields, its status not yet checked against `reviewStatuses`. */
export interface ReviewMark {
  status: string;
  /** Empty until a review is stamped. */
  reviewers: string[];
  /** The review's day (YYYY-MM-DD) and the file's fingerprint then; absent until a review is stamped. */
  stamp?: { date: string; fingerprint: string };
}

/** Whether a file takes a review line: a kind that holds comments, and no file a generator rewrites. */
export const isReviewable = (file: string) => styleOf(file) !== undefined && !generated.some((pattern) => pattern.test(file));

/** The index of the line the review line takes: after a shebang, Markdown front matter or a Dockerfile's parser directives. */
export function markLineIndex(lines: string[], file: string): number {
  if (lines[0].startsWith('#!')) return 1;
  if (extname(file).startsWith('.md') && lines[0] === '---') return lines.indexOf('---', 1) + 1;
  let index = 0;
  if (basename(file) === 'Dockerfile') while (index < lines.length && dockerDirective.test(lines[index])) index += 1;
  return index;
}

/** Reads a review line, in the form of CLI 0.16 too; undefined when the line is none. */
export function readMark(line: string, file: string): ReviewMark | undefined {
  const [open, close] = commentStyle(file);
  if (!line.startsWith(`${open} review`) || !line.endsWith(close)) return undefined;
  const text = line.slice(open.length + 1, close ? -close.length : undefined);
  const groups = (markPattern.exec(text) ?? oldMarkPattern.exec(text))?.groups;
  if (!groups) return undefined;
  const { reviewers, status, date, fingerprint } = groups;
  return { status, reviewers: reviewers ? reviewers.split(',') : [], ...(date ? { stamp: { date, fingerprint } } : {}) };
}

/** Whether a line opens a review line, readable or not. */
export function startsMark(line: string, file: string): boolean {
  return line.startsWith(`${commentStyle(file)[0]} review`);
}

/** Writes a review line in the file's comment syntax. */
export function formatMark(mark: ReviewMark, file: string): string {
  const [open, close] = commentStyle(file);
  const who = mark.reviewers.length ? ` by:${mark.reviewers.join(',')}` : '';
  const stamp = mark.stamp ? ` (${mark.stamp.date}, ${mark.stamp.fingerprint})` : '';
  return `${open} review:${mark.status}${who}${stamp}${close}`;
}

/** The lines to insert for a file that lacks a review line: the line, and a blank line where Biome sets one. */
export function newMarkLines(lines: string[], index: number, file: string): string[] {
  const spacer = blankLineAfter.has(extname(file)) && index === 0 && lines[0] !== '' ? [''] : [];
  return [formatMark({ status: 'unreviewed', reviewers: [] }, file), ...spacer];
}

/** The text of a reviewable file without its review line, and without the blank line that sets it off: any other comment stays. */
export function withoutMark(text: string, file: string): string {
  const lines = text.split('\n');
  const index = markLineIndex(lines, file);
  const mark = readMark(lines[index] ?? '', file);
  if (!mark || !reviewStatuses.includes(mark.status)) return text;
  return lines.toSpliced(index, lines[index + 1] === '' ? 2 : 1).join('\n');
}

/** First 8 hex characters of a SHA-256 of the file without its review line and the README's count block. */
export function fingerprintOf(lines: string[], index: number): string {
  const start = lines.indexOf(countMarkers.start);
  const end = start === -1 ? -1 : lines.indexOf(countMarkers.end, start);
  const kept = lines.filter((_, at) => at !== index && (end === -1 || at < start || at > end));
  return createHash('sha256').update(kept.join('\n').trimEnd()).digest('hex').slice(0, 8);
}
