// review:unreviewed

import { git } from '../utils/git';
import { writeReviewCount } from './review-count';
import { writeMarks } from './write-marks';

/** Reports a run's outcome and, when every line reads, rewrites the README's count. */
async function finish(repoRoot: string, outcome: Awaited<ReturnType<typeof writeMarks>>, forCommit: boolean): Promise<number> {
  const { added, stamped, rewritten, kept, errors } = outcome;
  const lines = (count: number) => `${count} ${count === 1 ? 'line' : 'lines'}`;
  if (added || stamped || rewritten) console.info(`[review] ${lines(added)} added, ${lines(stamped)} stamped, ${rewritten} rewritten, ${kept} kept`);
  if (errors.length) {
    console.error(errors.join('\n'));
    return 1;
  }
  await writeReviewCount(repoRoot, forCommit);
  return 0;
}

/**
 * The commit hook over the staged files, or over every tracked file when none are given: writes the review lines and
 * stamps the reviews a person raised, then the README's count.
 * @returns the exit code: 1 when a line is unreadable or the commit would stamp a review it may not
 */
export async function runReviewHook(repoRoot: string, paths: string[]): Promise<number> {
  const files = paths.length ? paths : (await git(['ls-files'], repoRoot)).split('\n');
  return finish(repoRoot, await writeMarks(repoRoot, files, true), paths.length > 0);
}

/**
 * `pnpm check`: writes the review line of every tracked and new file and the README's count in the working copy. It
 * passes over a status a person set and has yet to commit: the commit stamps the review.
 * @returns the exit code: 1 when a line is unreadable
 */
export async function runReviewCheck(repoRoot: string): Promise<number> {
  const files = (await git(['ls-files', '--cached', '--others', '--exclude-standard'], repoRoot)).split('\n');
  return finish(repoRoot, await writeMarks(repoRoot, files, false), false);
}
