// review:unreviewed

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getWorkspacePackages, matchPackage, type RowKind, rowKindOf } from '../stats/file-kinds';
import { plural } from '../utils/display';
import { git } from '../utils/git';
import { countMarkers, fingerprintOf, isReviewable, markLineIndex, readMark } from './review-line';

/** Files that take a review line, and how many of them hold the text a person reviewed in part or whole. */
interface Tally {
  files: number;
  partly: number;
  reviewed: number;
  /** Reviewed files whose text no longer has the fingerprint of the review: `partly` and `reviewed` leave them out. */
  changed: number;
}

interface PackageReviews extends Tally {
  name: string;
}

export interface ReviewCount extends Tally {
  /** Files that carry a review line, readable or not; `pnpm check` or the commit hook adds the rest. */
  marked: number;
  rowKind: RowKind;
  /** Largest first. */
  packages: PackageReviews[];
}

/** Counts the review line of every tracked file, in total and by workspace package or folder. */
export async function countReviews(repoRoot: string): Promise<ReviewCount> {
  const [listed, workspace] = await Promise.all([git(['ls-files'], repoRoot), getWorkspacePackages(repoRoot)]);
  const total = { files: 0, partly: 0, reviewed: 0, changed: 0, marked: 0 };
  const packages = new Map<string, PackageReviews>();

  for (const file of listed.split('\n')) {
    if (!file || !isReviewable(file) || !existsSync(join(repoRoot, file))) continue;
    const lines = (await readFile(join(repoRoot, file), 'utf8')).split('\n');
    const index = markLineIndex(lines, file);
    // A file of front matter alone has no line at the index the review line takes.
    const mark = readMark(lines[index] ?? '', file);
    // A status the next commit stamps has no fingerprint yet.
    const changed = mark?.stamp !== undefined && mark.stamp.fingerprint !== fingerprintOf(lines, index);
    const name = matchPackage(file, workspace);
    const entry = packages.get(name) ?? { name, files: 0, partly: 0, reviewed: 0, changed: 0 };
    packages.set(name, entry);
    for (const tally of [total, entry]) {
      tally.files += 1;
      if (changed) tally.changed += 1;
      else if (mark?.status === 'partly') tally.partly += 1;
      else if (mark?.status === 'reviewed') tally.reviewed += 1;
    }
    if (mark) total.marked += 1;
  }
  return { ...total, rowKind: rowKindOf(workspace), packages: [...packages.values()].sort((a, b) => b.files - a.files) };
}

// A new file seldom changes the README: counts of a hundred or more round to tens.
const about = (count: number) => (count < 100 ? count : Math.round(count / 10) * 10).toLocaleString('en-US');

const share = ({ files, partly, reviewed }: Tally) => `${files ? Math.round(((partly + reviewed) / files) * 100) : 0}%`;

/** The README's count block: one line that unfolds a table by package or folder. */
function formatReviewMarkdown(count: ReviewCount): string[] {
  const wholly = `${plural(count.reviewed, 'file')} fully`;
  return [
    countMarkers.start,
    '<details>',
    `<summary>Reviewed so far: ${wholly} and ${count.partly} partly out of about ${about(count.files)} (${share(count)}), ${count.changed} changed since review</summary>`,
    '',
    `| ${count.rowKind === 'package' ? 'Package' : 'Folder'} | Files | Reviewed | Partly | Share | Changed since |`,
    '| :-- | --: | --: | --: | --: | --: |',
    ...count.packages.map((row) => `| ${row.name} | ${about(row.files)} | ${row.reviewed} | ${row.partly} | ${share(row)} | ${row.changed} |`),
    `| **total** | **${about(count.files)}** | **${count.reviewed}** | **${count.partly}** | **${share(count)}** | **${count.changed}** |`,
    '',
    '</details>',
    countMarkers.end,
  ];
}

/** Replaces the count block between its markers; a text without both markers stays as it is. */
function replaceBlock(text: string, block: string[]): string {
  const lines = text.split('\n');
  const start = lines.indexOf(countMarkers.start);
  const end = start === -1 ? -1 : lines.indexOf(countMarkers.end, start);
  return end === -1 ? text : lines.toSpliced(start, end - start + 1, ...block).join('\n');
}

/**
 * Rewrites the count block of README.md. For a commit it also rewrites the staged copy on its own: other unstaged
 * README edits stay out of the commit. A README without the markers is left alone and nothing is counted.
 */
export async function writeReviewCount(repoRoot: string, forCommit: boolean): Promise<void> {
  const readme = join(repoRoot, 'README.md');
  const working = existsSync(readme) ? await readFile(readme, 'utf8') : '';
  if (!working.split('\n').includes(countMarkers.start)) return;

  const block = formatReviewMarkdown(await countReviews(repoRoot));
  const next = replaceBlock(working, block);
  if (next !== working) await writeFile(readme, next);
  if (!forCommit) return;

  // The git helper trims its output, which would drop the README's last newline.
  const staged = execFileSync('git', ['show', ':README.md'], { cwd: repoRoot, encoding: 'utf8' });
  const updated = replaceBlock(staged, block);
  if (updated === staged) return;
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repoRoot, input: updated, encoding: 'utf8' }).trim();
  await git(['update-index', '--cacheinfo', `100644,${blob},README.md`], repoRoot);
}
