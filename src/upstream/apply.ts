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
  hasMergeAttribute,
  isMoveBetween,
  listIndexEntries,
  listStagedPaths,
  listTree,
  merge,
  mergeBlobs,
  mergeInProgress,
  moveFromRef,
  placeMerge,
  removeFilesFully,
} from '../utils/git';
import { changedFromUpstream, withFolders } from './classify';
import type { AnalyzedFile } from './model';
import { isIgnored } from './protection';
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
 * The paths among `paths` a write would delete another file for: the index holds a file where the path needs a folder,
 * or a folder where it needs a file.
 */
async function listClashes(repoRoot: string, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const held = [...(await listIndexEntries(repoRoot)).keys()];
  const [files, folders] = [new Set(held), new Set(held.flatMap((path) => withFolders(path).slice(1)))];
  const isTaken = ([path, ...above]: string[]) => folders.has(path) || above.some((folder) => files.has(folder));
  return new Set(paths.filter((path) => isTaken(withFolders(path))));
}

/**
 * Merge each file a side moved and both changed, which git's merge of paths left apart at its old and its new one. The
 * result stands at the new path alone, merged or as a conflict of three versions. A file git left in any other state than
 * its three versions give at those paths stays as it is, and so does one that git merges by no line: its conflicts hold
 * every side. A pair whose two ends are no longer alike stays apart too: that check only leaves pairs out, and makes none.
 * @returns the files it merged, those left as a conflict included
 */
async function mergeMovedFiles(repoRoot: string, upstreamRef: string, mergeBaseRef: string, files: AnalyzedFile[]): Promise<Set<AnalyzedFile>> {
  const mergedFiles = new Set<AnalyzedFile>();
  const moved = files.filter(({ resolution, oldCopy, renamedFrom, movedTo }) => resolution === 'merge' && !oldCopy && (renamedFrom || movedTo));
  if (moved.length === 0) return mergedFiles;
  spinnerText(`merging ${moved.length} moved files...`);
  const refs = [mergeBaseRef, 'HEAD', upstreamRef];
  const trees = await Promise.all(refs.map(async (ref) => new Map((await listTree(repoRoot, ref)).map((entry) => [entry.path, entry]))));
  const names = [await git(['rev-parse', '--short', mergeBaseRef], repoRoot), 'HEAD', upstreamRef];
  const index = await listIndexEntries(repoRoot);

  for (const file of moved) {
    const { path, renamedFrom = path, movedTo } = file;
    const paths = [renamedFrom, movedTo ?? renamedFrom, path];
    const versions = paths.flatMap((at, side) => {
      const entry = trees[side].get(at);
      return entry ? [{ ...entry, stage: side + 1, label: `${names[side]}:${at}` }] : [];
    });
    if (versions.length < 3 || versions.some(({ mode }) => !mode.startsWith('100'))) continue;
    const [base, ours, theirs] = versions;

    const to = movedTo ?? path;
    const isAsMerged = (at: string) => {
      const here = versions.filter((version) => version.path === at);
      // git settles a path one side alone has, and deletes one that only the base has
      const expected = here.length > 1 ? here : here.filter(({ stage }) => stage > 1).map((version) => ({ ...version, stage: 0 }));
      const held = index.get(at) ?? [];
      return held.length === expected.length && held.every(({ stage, sha }, n) => stage === expected[n].stage && sha === expected[n].sha);
    };
    if (!paths.every(isAsMerged) || (await hasMergeAttribute(repoRoot, to))) continue;
    const ends = [ours, theirs].filter((version) => version.path !== base.path);
    const alike = await Promise.all(ends.map((end) => isMoveBetween(repoRoot, mergeBaseRef, refs[end.stage - 1], base.path, end.path)));
    if (alike.includes(false)) continue;
    const merged = await mergeBlobs(repoRoot, ours, base, theirs);
    if (!merged) continue;
    const mode = ours.mode === base.mode ? theirs.mode : ours.mode;
    const old = paths.filter((at) => at !== to && index.has(at));
    await placeMerge(repoRoot, { mode, sha: merged.sha, path: to }, old, merged.clean ? [] : versions);
    mergedFiles.add(file);
  }
  return mergedFiles;
}

/**
 * Apply the merge directly in the app (`git merge --no-commit`), with no worktree so conflicts
 * surface in the IDE, and leave it staged for IDE 3-way conflict resolution, conflicts keeping their
 * markers. git merges each path alone and pairs no move: files are classified from git refs before the
 * merge starts, and the classifier's moves are the only ones. Right after the merge the protected files
 * go back to the app side in one batch, every ignored path the classifier did not decide with them, and
 * a moved file both sides changed is merged at its new path ({@link mergeMovedFiles}). The app's file at an
 * ignored path wins its name: a file of upstream whose folder it is, or that has the name of its folder, is
 * removed and listed. Any other write that would delete a file is left out and listed. A file both sides
 * changed keeps the app's review line ({@link keepAppReviewLines}).
 */
export async function applyDirectMerge(
  repoRoot: string,
  upstreamRef: string,
  mergeBaseRef: string,
  files: AnalyzedFile[],
  config: CellaCliConfig,
): Promise<AppliedMerge> {
  const restored = new Set<string>();
  const removed = new Set<string>();
  const moved: { from: string; to: string }[] = [];
  const decided = new Set<string>();
  for (const { path, resolution, renamedFrom, oldCopy, existsInApp } of files) {
    if (resolution === 'keep') (existsInApp ? restored : removed).add(path);
    if (!renamedFrom) continue;
    if (resolution === 'move') moved.push({ from: renamedFrom, to: path });
    if (oldCopy === 'stays') restored.add(renamedFrom);
    if (resolution === 'move' || resolution === 'take') decided.add(path);
    if (oldCopy === 'deleted' || (!oldCopy && decided.has(path))) decided.add(renamedFrom);
  }

  // The temporary graft makes the merge 3-way against the recorded upgrade point, not git's own
  // (squash-stale) merge-base; without it, upstream hunks earlier upgrades integrated re-apply or
  // re-conflict on every run. A renamed upgrade point is in neither history, so both sides get one.
  spinnerText('starting merge in the app...');
  await withUpgradePointGraft(repoRoot, ['HEAD', upstreamRef], mergeBaseRef, () => merge(repoRoot, upstreamRef));

  const [head, upstream, staged] = await Promise.all([
    getFileHashesAtRef(repoRoot, 'HEAD'),
    getFileHashesAtRef(repoRoot, upstreamRef),
    listStagedPaths(repoRoot),
  ]);
  const own = new Set([...head.keys()].filter((path) => isIgnored(path, config) && !decided.has(path)));
  const ownInFolder = new Map(
    [...own].flatMap((path) =>
      withFolders(path)
        .slice(1)
        .map((folder): [string, string] => [folder, path]),
    ),
  );
  // Where one side has a folder at the path of the other's file, git gives the file a name neither has (`tool~HEAD`)
  const originOf = (path: string) => (head.has(path) || upstream.has(path) ? path : path.replace(/~[^~]*$/, ''));
  const renamedByGit = new Map(staged.filter((path) => originOf(path) !== path).map((path) => [originOf(path), path]));
  const notArrived: string[] = [];
  for (const path of staged) {
    if (own.has(path)) restored.add(path);
    if (head.has(path)) continue;
    const origin = originOf(path);
    const holder =
      withFolders(origin)
        .slice(1)
        .find((folder) => own.has(folder)) ?? ownInFolder.get(origin);
    const nameTaken = holder !== undefined && (path === origin || isIgnored(origin, config));
    if (nameTaken || (isIgnored(origin, config) && !decided.has(origin))) removed.add(path);
    if (nameTaken && upstream.has(origin)) notArrived.push(`${origin} · your app has ${holder}`);
  }

  if (removed.size > 0) {
    spinnerText(`removing ${removed.size} protected files the app lacks...`);
    await removeFilesFully(repoRoot, [...removed]);
  }
  const clashes = await listClashes(repoRoot, [...restored]);
  const restoring = [...restored].filter((path) => !clashes.has(path));
  if (restoring.length > 0) {
    spinnerText(`restoring ${restoring.length} protected files...`);
    await checkoutFromRef(repoRoot, 'HEAD', restoring);
  }
  const moveClashes = await listClashes(
    repoRoot,
    moved.map(({ to }) => to),
  );
  for (const { from, to } of moved) {
    if (moveClashes.has(to)) {
      clashes.add(`${from} → ${to}`);
      continue;
    }
    spinnerText(`→ ${from} → ${to}: keeping your copy (moved in upstream)`);
    await moveFromRef(repoRoot, 'HEAD', from, to);
    const leftCopy = renamedByGit.get(from);
    if (leftCopy) await removeFilesFully(repoRoot, [leftCopy]);
  }
  if (notArrived.length > 0) {
    const count = plural(notArrived.length, 'file');
    printProgressStep(
      'not arrived',
      `${count} of upstream, where your app has a file or folder of that name in an ignored path\n${notArrived.join('\n')}`,
    );
  }
  if (clashes.size > 0) {
    const count = plural(clashes.size, 'protected file');
    printProgressStep('not kept', `${count} of your app, where another file or folder has the name: git's result stands\n${[...clashes].join('\n')}`);
  }
  const mergedMoves = await mergeMovedFiles(repoRoot, upstreamRef, mergeBaseRef, files);
  const isApart = (file: AnalyzedFile) => Boolean(file.renamedFrom || file.movedTo) && !mergedMoves.has(file);
  await keepAppReviewLines(repoRoot, files, isApart);

  const remainingConflicts = await getConflictedFiles(repoRoot);
  const conflicted = new Set(remainingConflicts.map(originOf));
  const isMerged = (file: AnalyzedFile) => {
    const { path, resolution, movedTo } = file;
    return resolution === 'merge' && !conflicted.has(movedTo ?? path) && !isApart(file);
  };
  const autoMergedFiles = files.filter(isMerged).map(({ path, movedTo }) => movedTo ?? path);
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
