// review:unreviewed

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git, upgradeCommitVariable } from '../utils/git';
import {
  fingerprintOf,
  formatMark,
  isReviewable,
  markLineIndex,
  newMarkLines,
  type ReviewMark,
  readMark,
  reviewStatuses,
  startsMark,
} from './review-line';

type Outcome = 'added' | 'stamped' | 'rewritten' | 'kept' | { error: string };

/** What every file of one hook run shares. */
interface RunContext {
  repoRoot: string;
  /** False in `pnpm check`: a review is stamped against the commit that records it. */
  stamp: boolean;
  /** A merge, cherry-pick or revert brings lines that others stamped: they stay as they arrive. */
  replaying: boolean;
  /** The upstream commit an upgrade commit brings: a line equal to that commit's is upstream's and takes no stamp. */
  upstreamCommit: string | undefined;
  /** The committer's handle, read on the first stamp; undefined when git names no handle. */
  reviewer: () => Promise<string | undefined>;
}

async function isReplaying(repoRoot: string): Promise<boolean> {
  const refs = await Promise.all(
    ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].map((ref) => git(['rev-parse', '-q', '--verify', ref], repoRoot, { ignoreErrors: true })),
  );
  return refs.some(Boolean);
}

/** `git config review.handle`, else `user.name`, when it reads as a GitHub handle. */
async function readHandle(repoRoot: string): Promise<string | undefined> {
  const handle =
    (await git(['config', 'review.handle'], repoRoot, { ignoreErrors: true })) ||
    (await git(['config', 'user.name'], repoRoot, { ignoreErrors: true }));
  return /^[\w-]+$/.test(handle) ? handle : undefined;
}

/** The review line of the file as the commit `ref` holds it; undefined for a file that commit lacks. */
async function committedLine(repoRoot: string, ref: string, file: string): Promise<string | undefined> {
  const text = await git(['show', `${ref}:${file}`], repoRoot, { ignoreErrors: true });
  if (!text) return undefined;
  const lines = text.split('\n');
  return lines[markLineIndex(lines, file)];
}

const sameStamp = (a: ReviewMark, b: ReviewMark | undefined) =>
  a.reviewers.join() === b?.reviewers.join() && a.stamp?.date === b.stamp?.date && a.stamp?.fingerprint === b.stamp?.fingerprint;

/**
 * Adds a missing review line, and stamps a raised or rewritten status with the committer, the date and the fingerprint.
 * A new reviewer of an unchanged file joins the reviewers; a review of a changed file replaces them.
 */
async function writeMark(context: RunContext, file: string): Promise<Outcome> {
  const path = join(context.repoRoot, file);
  const lines = (await readFile(path, 'utf8')).split('\n');
  const index = markLineIndex(lines, file);
  if (index === 0 && lines[0] === '---' && /\.mdx?$/.test(file)) return { error: `${file}: front matter has no closing ---` };
  const current = lines[index] ?? '';
  const replace = (line: string) => writeFile(path, lines.toSpliced(index, 1, line).join('\n'));

  if (!startsMark(current, file)) {
    await writeFile(path, lines.toSpliced(index, 0, ...newMarkLines(lines, index, file)).join('\n'));
    return 'added';
  }

  const mark = readMark(current, file);
  if (!mark) return { error: `${file}:${index + 1}: unreadable review line: ${current}` };
  if (!reviewStatuses.includes(mark.status)) return { error: `${file}:${index + 1}: status must be one of ${reviewStatuses.join(', ')}` };

  /** Leaves what the line records as it is, and writes a line of CLI 0.16 in today's form. */
  const keep = async (): Promise<Outcome> => {
    const line = formatMark(mark, file);
    if (line === current) return 'kept';
    await replace(line);
    return 'rewritten';
  };

  if (mark.status === 'unreviewed') {
    if (!mark.reviewers.length && !mark.stamp) return keep();
    await replace(formatMark({ status: 'unreviewed', reviewers: [] }, file));
    return 'stamped';
  }

  if (!context.stamp || context.replaying) return keep();
  const committed = await committedLine(context.repoRoot, 'HEAD', file);
  const before = committed === undefined ? undefined : readMark(committed, file);
  // Compared by field: a line the commit only rewrites in today's form is no new review.
  if (mark.status === before?.status && sameStamp(mark, before)) return keep();
  // A person rewrites only the status: a stamp the last commit lacks came with the file, from an upgrade or a rename.
  if (mark.stamp && !sameStamp(mark, before)) return keep();
  if (context.upstreamCommit && (await committedLine(context.repoRoot, context.upstreamCommit, file)) === current) return keep();

  const handle = await context.reviewer();
  if (!handle) return { error: `${file}:${index + 1}: git names no handle to stamp: set yours with git config review.handle <github-handle>` };
  const fingerprint = fingerprintOf(lines, index);
  const sameVersion = before?.status === mark.status && before.stamp?.fingerprint === fingerprint;
  const reviewers = [...new Set([...(sameVersion ? before.reviewers : []), handle])];
  await replace(formatMark({ status: mark.status, reviewers, stamp: { date: new Date().toISOString().slice(0, 10), fingerprint } }, file));
  return 'stamped';
}

/**
 * Writes the review lines of the given files that take one, and with `stamp` the reviews a person raised.
 * @returns the count of each outcome, and an error per file whose line is unreadable or whose review may not be stamped
 */
export async function writeMarks(repoRoot: string, paths: string[], stamp: boolean) {
  const files = paths.filter((file) => file && isReviewable(file) && existsSync(join(repoRoot, file)));
  let handle: Promise<string | undefined> | undefined;
  const context: RunContext = {
    repoRoot,
    stamp,
    replaying: await isReplaying(repoRoot),
    upstreamCommit: process.env[upgradeCommitVariable],
    reviewer: () => {
      handle ??= readHandle(repoRoot);
      return handle;
    },
  };

  const counts = { added: 0, stamped: 0, rewritten: 0, kept: 0 };
  const errors: string[] = [];
  for (const file of files) {
    const outcome = await writeMark(context, file);
    if (typeof outcome === 'string') counts[outcome] += 1;
    else errors.push(outcome.error);
  }
  return { ...counts, errors };
}
