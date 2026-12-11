import { writeReviewCount } from './review-count';
import { writeMarks } from './write-marks';

/**
 * The commit hook over the staged files, or over every tracked file when none are given: writes the review lines, then
 * the README's count.
 * @returns the exit code: 1 when a line is unreadable or the commit would stamp a review it may not
 */
export async function runReviewHook(repoRoot: string, paths: string[]): Promise<number> {
  const { added, stamped, kept, errors } = await writeMarks(repoRoot, paths);
  if (added || stamped) console.info(`[review] ${added} lines added, ${stamped} lines stamped, ${kept} kept`);
  if (errors.length) {
    console.error(errors.join('\n'));
    return 1;
  }
  await writeReviewCount(repoRoot, paths.length > 0);
  return 0;
}
