// review:unreviewed

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { holdsForkMarker } from '../style/vocabulary-rules';
import { printProgressStep, spinnerText } from '../utils/display';
import { checkoutFromRef, getConflictedFiles, git, merge, mergeInProgress, moveFromRef, removeFilesFully } from '../utils/git';
import { changedFromUpstream } from './classify';
import type { AnalyzedFile } from './model';
import { formatMergeInProgressDetail } from './report';
import { keepAppReviewLines } from './review-lines';
import { withUpgradePointGraft } from './upgrade-point';

/** What {@link applyDirectMerge} left in the app. */
interface AppliedMerge {
  remainingConflicts: string[];
  autoMergedFiles: string[];
  /** The auto-merged files that hold a fork marker. */
  markedFiles: string[];
}

/**
 * Apply the merge directly in the app (`git merge --no-commit`), with no worktree so conflicts
 * surface in the IDE, and leave it staged for IDE 3-way conflict resolution, conflicts keeping their
 * markers. git's result stands for every file but the protected ones, which go back to the app side in
 * one batch right after it: files are classified from git refs before the merge starts. A file both
 * sides changed keeps the app's review line ({@link keepAppReviewLines}).
 */
export async function applyDirectMerge(repoRoot: string, upstreamRef: string, mergeBaseRef: string, files: AnalyzedFile[]): Promise<AppliedMerge> {
  const restored: string[] = [];
  const removed: string[] = [];
  const moved: { from: string; to: string }[] = [];
  for (const file of files) {
    if (file.resolution === 'keep') (file.existsInApp ? restored : removed).push(file.path);
    else if (file.resolution === 'move' && file.renamedFrom) moved.push({ from: file.renamedFrom, to: file.path });
  }

  // The temporary graft makes the merge 3-way against the recorded upgrade point, not git's own
  // (squash-stale) merge-base; without it, upstream hunks earlier upgrades integrated re-apply or
  // re-conflict on every run. A renamed upgrade point is in neither history, so both sides get one.
  spinnerText('starting merge in the app...');
  await withUpgradePointGraft(repoRoot, ['HEAD', upstreamRef], mergeBaseRef, () => merge(repoRoot, upstreamRef));

  if (restored.length > 0) {
    spinnerText(`restoring ${restored.length} protected files...`);
    await checkoutFromRef(repoRoot, 'HEAD', restored);
  }
  if (removed.length > 0) {
    spinnerText(`removing ${removed.length} protected files the app lacks...`);
    await removeFilesFully(repoRoot, removed);
  }
  for (const { from, to } of moved) {
    spinnerText(`→ ${from} → ${to}: keeping your copy (moved in upstream)`);
    await moveFromRef(repoRoot, 'HEAD', from, to);
  }
  await keepAppReviewLines(repoRoot, files);

  const remainingConflicts = await getConflictedFiles(repoRoot);
  const conflicted = new Set(remainingConflicts);
  const autoMergedFiles = files.filter((file) => file.resolution === 'merge' && !conflicted.has(file.path)).map((file) => file.path);
  const markedFiles: string[] = [];
  for (const path of autoMergedFiles) {
    if (holdsForkMarker(path, await readFile(join(repoRoot, path), 'utf8').catch(() => ''))) markedFiles.push(path);
  }
  return { remainingConflicts, autoMergedFiles, markedFiles };
}

/**
 * Settle the merge {@link applyDirectMerge} left, and print its step: it stays staged while it holds
 * conflicts or upstream changes, with MERGE_HEAD in place so the IDE shows a 3-way merge, `git merge
 * --abort` works, and the finishing rerun tells a staged upgrade from a dirty tree, then commits it
 * single-parent. A merge whose files all resolve to `none` brings nothing and is aborted; upstream
 * already in HEAD starts none. Returns whether the merge stays staged.
 */
export async function settleMerge(repoRoot: string, files: AnalyzedFile[], applied: AppliedMerge): Promise<boolean> {
  const conflicts = applied.remainingConflicts.length;
  if (conflicts > 0) {
    printProgressStep('merged', formatMergeInProgressDetail(conflicts, applied.autoMergedFiles, repoRoot, applied.markedFiles));
    return true;
  }
  const merging = await mergeInProgress(repoRoot);
  if (merging && files.some((file) => file.resolution !== 'none')) {
    const fromUpstream = changedFromUpstream(files).length;
    printProgressStep('upgraded', `${fromUpstream > 0 ? `${fromUpstream} files from upstream` : 'upstream changes'} (staged for review)`);
    return true;
  }
  if (merging) await git(['merge', '--abort'], repoRoot);
  printProgressStep('up to date', 'no upstream changes to merge');
  return false;
}
