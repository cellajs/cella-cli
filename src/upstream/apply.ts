// review:unreviewed

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CellaCliConfig } from '../config/types';
import { holdsForkMarker } from '../style/vocabulary-rules';
import { plural, printProgressStep, spinnerText } from '../utils/display';
import {
  checkoutFromRef,
  getConflictedFiles,
  getFileHashesAtRef,
  git,
  listIndexPaths,
  listMergeMoves,
  listMergeRelocations,
  listStagedPaths,
  merge,
  mergeInProgress,
  moveFromRef,
  removeFilesFully,
} from '../utils/git';
import { changedFromUpstream } from './classify';
import type { AnalyzedFile } from './model';
import { isIgnored, isUnderAnyFolder } from './protection';
import { formatMergeInProgressDetail } from './report';
import { keepAppReviewLines } from './review-lines';
import { withUpgradePointGraft } from './upgrade-point';

/** What {@link applyDirectMerge} left in the app. */
interface AppliedMerge {
  remainingConflicts: string[];
  autoMergedFiles: string[];
  /** The auto-merged files that hold a fork marker. */
  markedFiles: string[];
  /** How many files hold a change from upstream. */
  fromUpstream: number;
}

/** Where a merge put the files it moved, and which paths the upgrade wrote over its result. */
interface MergedPaths {
  /** The files upstream moved: each old path with its new one. */
  upstreamMoves: ReadonlyMap<string, string>;
  /** The files git moved though no side did ({@link listMergeRelocations}): each old path with its new one. */
  relocations: ReadonlyMap<string, string>;
  /** Paths that hold the copy the classifier chose, whatever git merged there. */
  written: ReadonlySet<string>;
}

/**
 * Put back what git's merge changed beyond the classifier's decisions, since git pairs renames at its own threshold and
 * moves app files along with a folder upstream renamed. Two rules hold for every file after it:
 * - An ignored path is as HEAD has it. A path the classifier decided keeps that result, and git's stands, conflicts
 *   included, for the files of an ignored folder upstream renamed whole.
 * - A file HEAD has is in the index, at its own path or where git moved it, unless upstream deleted it unedited or its
 *   old copy went with a move the classifier decided.
 * @returns the app's files put back, sorted
 */
async function putAppFilesBack(
  repoRoot: string,
  upstreamRef: string,
  files: AnalyzedFile[],
  config: CellaCliConfig,
  { upstreamMoves, relocations, written }: MergedPaths,
): Promise<string[]> {
  const [head, index, staged] = await Promise.all([getFileHashesAtRef(repoRoot, 'HEAD'), listIndexPaths(repoRoot), listStagedPaths(repoRoot)]);
  const decided = new Set<string>();
  const gone = new Set<string>();
  for (const { path, renamedFrom, resolution, oldCopy } of files) {
    if (resolution === 'remove') gone.add(path);
    if (!renamedFrom) continue;
    const moves = resolution === 'move' || resolution === 'take';
    if (moves) decided.add(path);
    if (oldCopy === 'deleted' || (moves && !oldCopy)) decided.add(renamedFrom);
    if (oldCopy === 'deleted' || (resolution !== 'merge' && !oldCopy)) gone.add(renamedFrom);
  }

  const moves = new Map([...upstreamMoves, ...relocations]);
  const oldPaths = new Map([...moves].map(([from, to]) => [to, from]));
  const upstreamPaths = files.filter((file) => file.existsInUpstream).map((file) => file.path);
  const holdsAny = (entry: string, paths: Iterable<string>) => [...paths].some((path) => isUnderAnyFolder(path, [entry]));
  const movedEntries = (config.ignored ?? []).filter((entry) => holdsAny(entry, upstreamMoves.keys()) && !holdsAny(entry, upstreamPaths));
  const movedWhole = (path: string) => isUnderAnyFolder(oldPaths.get(path) ?? path, movedEntries);
  const wrong = staged.filter((path) => isIgnored(path, config) && !decided.has(path) && !movedWhole(path));
  for (const path of wrong) {
    if (head.has(path)) index.add(path);
    else index.delete(path);
  }

  /** Where the merge holds the file HEAD has at `path`: git may move it twice, into a folder and beside a clash there. */
  const mergedTo = (path: string) => {
    let to = moves.get(path);
    for (const seen = new Set([path]); to !== undefined && !seen.has(to) && !index.has(to); to = moves.get(to)) seen.add(to);
    return to !== undefined && index.has(to) ? to : undefined;
  };
  const overwritten = new Set([...wrong, ...written]);
  const missing = [...head.keys()].filter((path) => {
    if (index.has(path) || gone.has(path)) return false;
    const to = mergedTo(path);
    return to === undefined || overwritten.has(to);
  });

  // Where git moved a file whose old path is settled, its second copy goes: upstream's own file arrives there, or nothing
  const copies = [...relocations].flatMap(([from, to]) =>
    overwritten.has(from) && index.has(from) && index.has(to) && !head.has(to) && !overwritten.has(to) ? [to] : [],
  );
  const taken = new Set(files.filter((file) => file.resolution === 'take').map((file) => file.path));
  const removed = [...wrong.filter((path) => !head.has(path)), ...copies.filter((path) => !upstreamPaths.includes(path))];
  const arriving = copies.filter((path) => taken.has(path));
  const putBack = [...wrong.filter((path) => head.has(path)), ...missing].sort();
  if (removed.length > 0) await removeFilesFully(repoRoot, removed);
  if (putBack.length > 0) await checkoutFromRef(repoRoot, 'HEAD', putBack);
  if (arriving.length > 0) await checkoutFromRef(repoRoot, upstreamRef, arriving);
  return putBack;
}

/**
 * Apply the merge directly in the app (`git merge --no-commit`), with no worktree so conflicts
 * surface in the IDE, and leave it staged for IDE 3-way conflict resolution, conflicts keeping their
 * markers. git's result stands for every file but the protected ones, which go back to the app side in
 * one batch right after it: files are classified from git refs before the merge starts. A file that left
 * protection arrives as upstream has it, whatever git merged into it from the app's old copy, and no other
 * app file is lost or changed in an ignored path ({@link putAppFilesBack}). A file both sides changed keeps
 * the app's review line ({@link keepAppReviewLines}).
 */
export async function applyDirectMerge(
  repoRoot: string,
  upstreamRef: string,
  mergeBaseRef: string,
  files: AnalyzedFile[],
  config: CellaCliConfig,
): Promise<AppliedMerge> {
  // git follows a move the classifier does not pair, from half the content on: no ignored copy merges into its new path
  const mergeMoves = await listMergeMoves(repoRoot, mergeBaseRef, upstreamRef);
  const mixesIgnored = ({ path, renamedFrom }: AnalyzedFile) => {
    const from = mergeMoves.get(path);
    return !renamedFrom && from !== undefined && isIgnored(from, config);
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
  const relocations = await withUpgradePointGraft(repoRoot, ['HEAD', upstreamRef], mergeBaseRef, async () => {
    const relocated = await listMergeRelocations(repoRoot, upstreamRef);
    await merge(repoRoot, upstreamRef);
    return relocated;
  });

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

  const putBack = await putAppFilesBack(repoRoot, upstreamRef, files, config, {
    upstreamMoves: new Map([...mergeMoves].map(([to, from]) => [from, to])),
    relocations,
    written: new Set([...restored, ...arriving, ...moved.map(({ to }) => to)]),
  });
  // Upstream's change to a file the app moved is in the moved copy: it went when that copy was put back
  const appMoves = putBack.length > 0 ? await listMergeMoves(repoRoot, mergeBaseRef, 'HEAD') : new Map<string, string>();
  const dropped = new Set(putBack.flatMap((path) => [path, appMoves.get(path) ?? path]));
  const upgraded = changedFromUpstream(files).filter(({ path, renamedFrom }) => !dropped.has(path) && !(renamedFrom && dropped.has(renamedFrom)));
  if (putBack.length > 0) {
    const count = plural(putBack.length, 'file');
    printProgressStep('put back', `${count} git merged or moved: each is as your app has it, without upstream's changes\n${putBack.join('\n')}`);
  }
  await keepAppReviewLines(repoRoot, files);

  const remainingConflicts = await getConflictedFiles(repoRoot);
  const conflicted = new Set(remainingConflicts);
  const autoMergedFiles = upgraded.filter((file) => file.resolution === 'merge' && !conflicted.has(file.path)).map((file) => file.path);
  const markedFiles: string[] = [];
  for (const path of autoMergedFiles) {
    if (holdsForkMarker(path, await readFile(join(repoRoot, path), 'utf8').catch(() => ''))) markedFiles.push(path);
  }
  return { remainingConflicts, autoMergedFiles, markedFiles, fromUpstream: upgraded.length };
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
    printProgressStep(
      'upgraded',
      `${applied.fromUpstream > 0 ? `${applied.fromUpstream} files from upstream` : 'upstream changes'} (staged for review)`,
    );
    return true;
  }
  if (merging) await git(['merge', '--abort'], repoRoot);
  printProgressStep('up to date', 'no upstream changes to merge');
  return false;
}
