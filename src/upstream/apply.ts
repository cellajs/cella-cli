// review:unreviewed

import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { holdsForkMarker } from '../style/vocabulary-rules';
import { plural, printProgressStep, spinnerText } from '../utils/display';
import {
  checkoutFromRef,
  getConflictedFiles,
  git,
  listIndexChanges,
  listMergeMoves,
  merge,
  mergeInProgress,
  moveFromRef,
  removeFilesFully,
} from '../utils/git';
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
 * Put every ignored path back as HEAD has it: git pairs renames at its own threshold, so it can merge, move or conflict
 * a path the classifier left alone. Paths of a move the classifier decided keep that result: the app's copy that moved
 * along with its entry, a file that arrived in an ignored folder, and the unedited old copy of one that left it. git
 * also moves a file the app added along with a folder upstream renamed; into or out of an ignored folder, such a file
 * goes back to its path at HEAD, so restoring the folder never loses it.
 * @returns how many paths differed
 */
async function restoreIgnoredPaths(repoRoot: string, files: AnalyzedFile[], isIgnored: (path: string) => boolean): Promise<number> {
  const decided = new Set<string>();
  for (const { path, renamedFrom, resolution, oldCopy } of files) {
    if (!renamedFrom) continue;
    const moves = resolution === 'move' || resolution === 'take';
    if (moves) decided.add(path);
    if (oldCopy === 'deleted' || (moves && !oldCopy)) decided.add(renamedFrom);
  }

  const changes = await listIndexChanges(repoRoot);
  const wrong = new Set([...changes.keys()].filter((path) => isIgnored(path) && !decided.has(path)));
  const onEitherSide = new Set(files.map((file) => file.path));
  const appFilesGone = files.filter(({ path, resolution }) => resolution === 'none' && changes.get(path)?.index === null).map((file) => file.path);
  for (const [path, { head, index }] of changes) {
    if (head !== null || index === null || onEitherSide.has(path)) continue;
    for (const from of appFilesGone) {
      if (changes.get(from)?.head !== index || basename(from) !== basename(path) || !(isIgnored(from) || isIgnored(path))) continue;
      wrong.add(from).add(path);
    }
  }

  const removed = [...wrong].filter((path) => changes.get(path)?.head === null);
  const restored = [...wrong].filter((path) => changes.get(path)?.head !== null);
  if (removed.length > 0) await removeFilesFully(repoRoot, removed);
  if (restored.length > 0) await checkoutFromRef(repoRoot, 'HEAD', restored);
  return wrong.size;
}

/**
 * Apply the merge directly in the app (`git merge --no-commit`), with no worktree so conflicts
 * surface in the IDE, and leave it staged for IDE 3-way conflict resolution, conflicts keeping their
 * markers. git's result stands for every file but the protected ones, which go back to the app side in
 * one batch right after it: files are classified from git refs before the merge starts. A file that left
 * protection arrives as upstream has it, whatever git merged into it from the app's old copy, and every
 * `isIgnored` path ends as HEAD has it ({@link restoreIgnoredPaths}). A file both sides changed keeps the
 * app's review line ({@link keepAppReviewLines}).
 */
export async function applyDirectMerge(
  repoRoot: string,
  upstreamRef: string,
  mergeBaseRef: string,
  files: AnalyzedFile[],
  isIgnored: (path: string) => boolean,
): Promise<AppliedMerge> {
  // git follows a move the classifier does not pair, from half the content on: no ignored copy merges into its new path
  const mergeMoves = await listMergeMoves(repoRoot, mergeBaseRef, upstreamRef);
  const mixesIgnored = ({ path, renamedFrom }: AnalyzedFile) => {
    const from = mergeMoves.get(path);
    return !renamedFrom && from !== undefined && isIgnored(from);
  };
  const arriving: string[] = [];
  const restored: string[] = [];
  const removed: string[] = [];
  const moved: { from: string; to: string }[] = [];
  for (const file of files) {
    if (file.resolution === 'keep') (file.existsInApp ? restored : removed).push(file.path);
    else if (file.resolution === 'move' && file.renamedFrom) moved.push({ from: file.renamedFrom, to: file.path });
    else if (file.resolution === 'take' && (file.oldCopy || mixesIgnored(file))) arriving.push(file.path);

    if (file.renamedFrom && file.oldCopy === 'stays') restored.push(file.renamedFrom);
    if (file.renamedFrom && file.oldCopy === 'deleted') removed.push(file.renamedFrom);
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
    spinnerText(`removing ${removed.length} files the app lacks or that upstream moved...`);
    await removeFilesFully(repoRoot, removed);
  }
  for (const { from, to } of moved) {
    spinnerText(`→ ${from} → ${to}: keeping your copy (moved in upstream)`);
    await moveFromRef(repoRoot, 'HEAD', from, to);
  }
  if (arriving.length > 0) await checkoutFromRef(repoRoot, upstreamRef, arriving);
  const unexpected = await restoreIgnoredPaths(repoRoot, files, isIgnored);
  if (unexpected > 0) printProgressStep('ignored', `${plural(unexpected, 'path')} git merged or moved put back as your app has them`);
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
