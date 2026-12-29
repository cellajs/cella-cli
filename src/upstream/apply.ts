// review:unreviewed

import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { CellaCliConfig } from '../config/types';
import { holdsForkMarker } from '../style/vocabulary-rules';
import { plural, printProgressStep, spinnerText } from '../utils/display';
import {
  checkoutFromRef,
  getConflictedFiles,
  getFileHashesAtRef,
  git,
  type IndexEntry,
  listIndexEntries,
  listMergeMoves,
  listMergeRelocations,
  listStagedPaths,
  merge,
  mergeBlobs,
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

/** The blob of every path in the three trees a merge compares: its base, the app at HEAD and upstream. */
interface MergeTrees {
  base: ReadonlyMap<string, string>;
  head: ReadonlyMap<string, string>;
  upstream: ReadonlyMap<string, string>;
}

const isUnmerged = (entries: IndexEntry[] = []) => entries.some(({ stage }) => stage > 0);

/** `path` and each path git moved it on to, in order: into a folder, and from there beside a clash. */
function relocatedPaths(relocations: ReadonlyMap<string, string>, path: string): string[] {
  const paths = new Set<string>();
  for (let at: string | undefined = path; at !== undefined && !paths.has(at); at = relocations.get(at)) paths.add(at);
  return [...paths];
}

/** A file of the app its own path no longer holds, and a path that may hold its content. */
interface ContentPair {
  from: string;
  to: string;
  /** Upstream's blob of the file git merged into `to`; absent where upstream has none. */
  theirs?: string;
}

/**
 * Which of `pairs` hold: the index has at `to` the blob HEAD has at `from`, or the blob git's merge makes of it and
 * upstream's there. The app's own copy at `to` proves nothing, and one path proves one file, the first of `pairs` it fits.
 * @returns each such `to` with its `from`
 */
async function findCarried(
  repoRoot: string,
  pairs: ContentPair[],
  { base, head }: MergeTrees,
  index: ReadonlyMap<string, IndexEntry[]>,
): Promise<Map<string, string>> {
  const merges = pairs.flatMap((pair) => {
    const [baseBlob, ours] = [base.get(pair.from), head.get(pair.from)];
    return baseBlob && ours && pair.theirs ? [{ pair, name: posix.basename(pair.to), base: baseBlob, ours, theirs: pair.theirs }] : [];
  });
  const blobs = merges.length > 0 ? await mergeBlobs(repoRoot, merges) : [];
  const merged = new Map(merges.map(({ pair }, at) => [pair, blobs[at]]));

  const carried = new Map<string, string>();
  const proven = new Set<string>();
  for (const pair of pairs) {
    const { from, to } = pair;
    if (proven.has(from) || carried.has(to)) continue;
    const held = (index.get(to) ?? []).filter(({ stage, blob }) => stage !== 1 && blob !== head.get(to));
    if (!held.some(({ blob }) => blob === head.get(from) || blob === merged.get(pair))) continue;
    carried.set(to, from);
    proven.add(from);
  }
  return carried;
}

/**
 * Put back what git's merge changed beyond the classifier's decisions, since git pairs renames at its own threshold and
 * moves app files along with a folder upstream renamed. Two rules hold for every file after it:
 * - An ignored path is as HEAD has it. A path the classifier decided keeps that result, and git's stands, conflicts
 *   included, for the files of an ignored folder upstream renamed whole.
 * - A file whose content is the app's is in the index, at its own path or with its content at another
 *   ({@link findCarried}), unless its old copy went with a move the classifier decided.
 * @returns the app's files put back, sorted, and the paths that hold the content of another app file
 */
async function putAppFilesBack(
  repoRoot: string,
  upstreamRef: string,
  files: AnalyzedFile[],
  config: CellaCliConfig,
  trees: MergeTrees,
  { upstreamMoves, relocations, written }: MergedPaths,
): Promise<{ putBack: string[]; carried: ReadonlyMap<string, string> }> {
  const { base, head, upstream } = trees;
  const [index, staged] = await Promise.all([listIndexEntries(repoRoot), listStagedPaths(repoRoot)]);
  const decided = new Set<string>();
  const gone = new Set<string>();
  const classified = new Map<string, string>();
  for (const { path, renamedFrom, resolution, oldCopy } of files) {
    if (resolution === 'remove') gone.add(path);
    if (!renamedFrom) continue;
    classified.set(renamedFrom, path);
    const moves = resolution === 'move' || resolution === 'take';
    if (moves) decided.add(path);
    if (oldCopy === 'deleted' || (moves && !oldCopy)) decided.add(renamedFrom);
    if (oldCopy === 'deleted' || (resolution !== 'merge' && !oldCopy)) gone.add(renamedFrom);
  }

  const relocatedFrom = new Map([...relocations].map(([from, to]) => [to, from]));
  const oldPaths = new Map([...upstreamMoves, ...relocations].map(([from, to]) => [to, from]));
  const upstreamPaths = files.filter((file) => file.existsInUpstream).map((file) => file.path);
  const holdsAny = (entry: string, paths: Iterable<string>) => [...paths].some((path) => isUnderAnyFolder(path, [entry]));
  const movedEntries = (config.ignored ?? []).filter((entry) => holdsAny(entry, upstreamMoves.keys()) && !holdsAny(entry, upstreamPaths));
  const movedWhole = (path: string) => isUnderAnyFolder(oldPaths.get(path) ?? path, movedEntries);
  const wrong = staged.filter((path) => isIgnored(path, config) && !decided.has(path) && !movedWhole(path));
  for (const path of wrong) {
    const blob = head.get(path);
    if (blob) index.set(path, [{ stage: 0, blob }]);
    else index.delete(path);
  }

  const overwritten = new Set([...wrong, ...written]);
  const lacking = [...head].filter(([path, blob]) => !index.has(path) && !gone.has(path) && blob !== base.get(path)).map(([path]) => path);
  const pairOf = (from: string, to: string): ContentPair => ({ from, to, theirs: upstream.get(to) ?? upstream.get(relocatedFrom.get(to) ?? to) });
  const paired = lacking.flatMap((path) =>
    [relocations.get(path), classified.get(path), upstreamMoves.get(path)]
      .flatMap((to) => (to === undefined ? [] : relocatedPaths(relocations, to)))
      .filter((to) => index.has(to) && !overwritten.has(to))
      .map((to) => pairOf(path, to)),
  );
  const carried = await findCarried(repoRoot, paired, trees, index);
  const listMissing = () => {
    const proven = new Set(carried.values());
    return lacking.filter((path) => !proven.has(path));
  };
  // git's merge may pair a file of the base otherwise than its diff: any path that holds more than one side's own file counts
  const mixed = [...index].filter(
    ([path, entries]) =>
      !overwritten.has(path) && !carried.has(path) && (isUnmerged(entries) || ![upstream.get(path), head.get(path)].includes(entries[0].blob)),
  );
  const others = listMissing().flatMap((path) => (base.has(path) ? mixed.map(([to]) => pairOf(path, to)) : []));
  for (const [to, from] of await findCarried(repoRoot, others, trees, index)) carried.set(to, from);
  const missing = listMissing();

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
  return { putBack, carried };
}

/**
 * Place upstream's copy of each file the classifier took from upstream where the merge left neither that copy nor a
 * conflict, as when git moved it into an ignored folder. A file the app moved or deleted stays away, and a path that
 * holds an app file's content (`carried`) keeps it.
 * @returns the files left out since an app file or folder has their name, sorted
 */
async function placeUpstreamFiles(
  repoRoot: string,
  upstreamRef: string,
  files: AnalyzedFile[],
  config: CellaCliConfig,
  { base, upstream }: MergeTrees,
  relocations: ReadonlyMap<string, string>,
  carried: ReadonlyMap<string, string>,
): Promise<string[]> {
  const index = await listIndexEntries(repoRoot);
  const absent = files.flatMap(({ path, resolution }) => {
    if (resolution !== 'take' || isIgnored(path, config) || carried.has(path)) return [];
    const entries = index.get(path);
    const settled = entries
      ? isUnmerged(entries) || entries[0].blob === upstream.get(path)
      : base.has(path) || relocatedPaths(relocations, path).some((to) => isUnmerged(index.get(to)));
    return settled ? [] : [path];
  });
  const clashes = (path: string) =>
    [...index.keys()].some((held) => held !== path && (isUnderAnyFolder(held, [path]) || isUnderAnyFolder(path, [held])));
  const notArrived = new Set(absent.filter(clashes));
  const placed = absent.filter((path) => !notArrived.has(path));
  if (placed.length > 0) await checkoutFromRef(repoRoot, upstreamRef, placed);
  return [...notArrived].sort();
}

/**
 * Apply the merge directly in the app (`git merge --no-commit`), with no worktree so conflicts
 * surface in the IDE, and leave it staged for IDE 3-way conflict resolution, conflicts keeping their
 * markers. git's result stands for every file but the protected ones, which go back to the app side in
 * one batch right after it: files are classified from git refs before the merge starts. A file that left
 * protection arrives as upstream has it, whatever git merged into it from the app's old copy, no other
 * app file is lost or changed in an ignored path ({@link putAppFilesBack}), and no file of upstream goes
 * missing without a line that says so ({@link placeUpstreamFiles}). A file both sides changed keeps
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
  const [mergeMoves, base, head, upstream] = await Promise.all([
    listMergeMoves(repoRoot, mergeBaseRef, upstreamRef),
    ...[mergeBaseRef, 'HEAD', upstreamRef].map((ref) => getFileHashesAtRef(repoRoot, ref)),
  ]);
  const trees: MergeTrees = { base, head, upstream };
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

  const { putBack, carried } = await putAppFilesBack(repoRoot, upstreamRef, files, config, trees, {
    upstreamMoves: new Map([...mergeMoves].map(([to, from]) => [from, to])),
    relocations,
    written: new Set([...restored, ...arriving, ...moved.map(({ to }) => to)]),
  });
  const notArrived = await placeUpstreamFiles(repoRoot, upstreamRef, files, config, trees, relocations, carried);
  // Upstream's change to a file the app moved is in the moved copy: it went when that copy was put back
  const appMoves = putBack.length > 0 ? await listMergeMoves(repoRoot, mergeBaseRef, 'HEAD') : new Map<string, string>();
  const dropped = new Set([...putBack.flatMap((path) => [path, appMoves.get(path) ?? path]), ...notArrived]);
  const lostItsSource = ({ renamedFrom }: AnalyzedFile) => renamedFrom !== undefined && dropped.has(renamedFrom);
  const index = await listIndexEntries(repoRoot);
  const upgraded = changedFromUpstream(files).filter(
    (file) => !dropped.has(file.path) && !(lostItsSource(file) && index.get(file.path)?.at(0)?.blob !== upstream.get(file.path)),
  );
  if (putBack.length > 0) {
    const count = plural(putBack.length, 'file');
    printProgressStep('put back', `${count} git merged or moved: each is as your app has it, without upstream's changes\n${putBack.join('\n')}`);
  }
  if (notArrived.length > 0) {
    const count = plural(notArrived.length, 'file');
    printProgressStep(
      'not arrived',
      `${count} of upstream, where a file or folder of your app has the name: take each by hand\n${notArrived.join('\n')}`,
    );
  }
  await keepAppReviewLines(repoRoot, files);

  const remainingConflicts = await getConflictedFiles(repoRoot);
  const conflicted = new Set(remainingConflicts);
  const autoMergedFiles = upgraded
    .filter((file) => file.resolution === 'merge' && !conflicted.has(file.path) && !lostItsSource(file))
    .map((file) => file.path);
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
