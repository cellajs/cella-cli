// review:unreviewed

import type { RuntimeConfig } from '../config/types';
import { isReviewable, withoutMark } from '../review/review-line';
import { spinnerText } from '../utils/display';
import {
  type FileChange,
  type FileChangeInfo,
  getDiffStat,
  getFileChangeInfo,
  getFileChanges,
  getFileHashesAtRef,
  listMovesInHistory,
  readBlobs,
} from '../utils/git';
import { isGeneratedFile } from '../utils/repo-files';
import { isManagedFile } from './managed-files';
import type { AnalysisSummary, AnalyzedFile, LeftFile, MergeResult, UnmergedFile, UpstreamContext } from './model';
import { ignoredEntries, isHeldPin, isIgnored, isPinned, isUnderAnyFolder, normalizeEntry } from './protection';

/** The protection rules the classifier applies (direction-specific). */
interface Protection {
  /** True if the file is inside owned/ignored territory (never merged). */
  isIgnored: (path: string) => boolean;
  /** True if the file is pinned (the app's copy wins). */
  isPinned: (path: string) => boolean;
  /** True if a pin holds a copy the app never edited too; unset, every pin does. A pin by name alone lets it follow upstream. */
  isHeldPin?: (path: string) => boolean;
  /** The config's entries, which tell a file that left its folder from a folder that moved. Unset (adopt), every entry counts as moved. */
  entries?: { ignored: string[]; pinned: string[] };
}

/** Whether a path keeps a copy the app never edited: ignored territory and every pin but one by name alone. */
function holdsUnedited(path: string, protection: Protection): boolean {
  return protection.isIgnored(path) || (protection.isPinned(path) && (protection.isHeldPin?.(path) ?? true));
}

/** Whether an ignored path can carry `upstreamOnly`: not managed and not generated output. */
function isReportableIgnored(filePath: string): boolean {
  return !isManagedFile(filePath) && !isGeneratedFile(filePath);
}

/** The tree facts `repairIncomingRenames` pairs against. */
interface RenameRepairContext {
  /** Paths at the merge-base. */
  basePaths: ReadonlySet<string>;
  /** Paths at the incoming tip. */
  incomingPaths: ReadonlySet<string>;
  /** Paths at the local tip. */
  localPaths: ReadonlySet<string>;
  /** True for a path whose local copy the merge carries whole (ignored or pinned). */
  isProtected: (path: string) => boolean;
  /** Each path incoming's own commits moved a file to, with the path it had at the merge-base. */
  historyMoves?: ReadonlyMap<string, string>;
}

const basenameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const dirnameOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Directory moves the same-named rename pairs agree on: source directory to the target directory most of its pairs name. */
function directoryMoves(changes: Map<string, FileChange>): Map<string, string> {
  const votes = new Map<string, Map<string, number>>();
  for (const [newPath, change] of changes) {
    if (change.status !== 'R' || !change.oldPath || basenameOf(change.oldPath) !== basenameOf(newPath)) continue;
    const from = dirnameOf(change.oldPath);
    const counts = votes.get(from) ?? new Map<string, number>();
    counts.set(dirnameOf(newPath), (counts.get(dirnameOf(newPath)) ?? 0) + 1);
    votes.set(from, counts);
  }
  const moves = new Map<string, string>();
  for (const [from, counts] of votes) {
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    if (ranked.length === 1 || ranked[0][1] > ranked[1][1]) moves.set(from, ranked[0][0]);
  }
  return moves;
}

const joinDir = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/**
 * Repairs incoming rename pairs in place so a moved file is carried by its path, not by git's
 * content pairing. Same or similar copies in a moved folder pair crosswise at `-M90%`
 * (`nl/app.json` to `nl/about.json`), which would land a protected file's local content at the
 * wrong path; a copy whose content pairs nowhere arrives as delete plus add, which would drop the
 * local copy for incoming's. A pair whose basename changes is re-aimed at the same-named path new
 * in incoming, in the directory its own files moved to, else in the one git's pairing points at;
 * crossed pairs swap in one pass, and any collision keeps git's pairing whole. A local path
 * incoming deleted is then paired with the same-named path added where its directory went, when
 * either path is protected: unpaired, a move into protected territory drops the file at both paths.
 * A file incoming moved in one commit and edited in others is paired from `historyMoves`: unpaired, the
 * app's copy stays at the old path and incoming's arrives at the new one.
 */
export function repairIncomingRenames(changes: Map<string, FileChange>, context: RenameRepairContext): void {
  const dirMoves = directoryMoves(changes);
  const snapshot = new Map(changes);

  const crossed: { from: string; oldPath: string; change: FileChange }[] = [];
  const keptTargets = new Set<string>();
  const renameSources = new Set<string>();
  for (const [newPath, change] of changes) {
    if (change.status !== 'R' || !change.oldPath) continue;
    renameSources.add(change.oldPath);
    if (basenameOf(change.oldPath) === basenameOf(newPath)) keptTargets.add(newPath);
    else crossed.push({ from: newPath, oldPath: change.oldPath, change });
  }

  // Desired target per crossed pair; its current key when no same-named path is new in incoming.
  const desired = new Map<string, string>();
  for (const pair of crossed) {
    const name = basenameOf(pair.oldPath);
    const mappedDir = dirMoves.get(dirnameOf(pair.oldPath));
    const candidates = [...(mappedDir === undefined ? [] : [joinDir(mappedDir, name)]), joinDir(dirnameOf(pair.from), name)];
    const target = candidates.find((path) => context.incomingPaths.has(path) && !context.basePaths.has(path) && !keptTargets.has(path));
    desired.set(pair.from, target ?? pair.from);
  }

  const targets = [...desired.values()];
  if (new Set(targets).size === targets.length) {
    const targetSet = new Set(targets);
    for (const pair of crossed) {
      const target = desired.get(pair.from) as string;
      if (target === pair.from) continue;
      changes.set(target, {
        status: 'R',
        oldPath: pair.oldPath,
        baseHash: pair.change.baseHash,
        targetHash: snapshot.get(target)?.targetHash ?? null,
      });
    }
    // A key every repaired pair left is an added file.
    for (const pair of crossed) {
      if (desired.get(pair.from) === pair.from || targetSet.has(pair.from)) continue;
      changes.set(pair.from, { status: 'A', baseHash: null, targetHash: snapshot.get(pair.from)?.targetHash ?? null });
    }
  }

  for (const [target, oldPath] of context.historyMoves ?? []) {
    const [arrival, removal] = [changes.get(target), changes.get(oldPath)];
    if (arrival?.status !== 'A' || removal?.status !== 'D' || context.basePaths.has(target) || renameSources.has(oldPath)) continue;

    changes.set(target, { status: 'R', oldPath, baseHash: removal.baseHash, targetHash: arrival.targetHash });
    changes.delete(oldPath);
    renameSources.add(oldPath);
  }

  for (const oldPath of context.localPaths) {
    if (context.incomingPaths.has(oldPath) || !context.basePaths.has(oldPath) || renameSources.has(oldPath)) continue;
    const mappedDir = dirMoves.get(dirnameOf(oldPath));
    if (mappedDir === undefined) continue;
    const target = joinDir(mappedDir, basenameOf(oldPath));
    if (!context.isProtected(oldPath) && !context.isProtected(target)) continue;
    if (!context.incomingPaths.has(target) || context.basePaths.has(target) || changes.get(target)?.status !== 'A') continue;

    changes.set(target, { status: 'R', oldPath, baseHash: null, targetHash: changes.get(target)?.targetHash ?? null });
    changes.delete(oldPath);
    renameSources.add(oldPath);
  }
}

/** The three trees the classifier compares: blob hash by path, and each side's changes since the merge-base. */
export interface Trees {
  base: Map<string, string>;
  app: Map<string, string>;
  upstream: Map<string, string>;
  appChanges: Map<string, FileChange>;
  upstreamChanges: Map<string, FileChange>;
  /** Each path upstream's own commits moved a file to since the merge-base, with its path there; read for an upgrade alone. */
  upstreamHistoryMoves?: ReadonlyMap<string, string>;
}

/**
 * Upstream's moves read from a base its word renames were applied to: each old path where the renames put it, and the
 * moves the renames made themselves left out, since both sides already hold them.
 */
export function movesFromRenamedBase(moves: ReadonlyMap<string, string>, renamePath: (path: string) => string): Map<string, string> {
  const kept = new Map<string, string>();
  for (const [to, from] of moves) {
    const renamed = renamePath(from);
    if (renamed !== to) kept.set(to, renamed);
  }
  return kept;
}

/**
 * Read the trees {@link classifyFiles} compares, with git plumbing on refs only, never the working tree.
 * `followHistory` also reads upstream's moves commit by commit, for a base that is upstream's own commit or that
 * commit with word renames applied (`renamePath`).
 */
async function readTrees(
  repoRoot: string,
  refs: { appRef: string; upstreamRef: string; baseRef: string },
  followHistory: boolean,
  renamePath?: (path: string) => string,
): Promise<Trees> {
  const { appRef, upstreamRef, baseRef } = refs;
  // Changes between base and each tip; rename detection runs at -M90%.
  const [base, app, upstream, appChanges, upstreamChanges, historyMoves] = await Promise.all([
    getFileHashesAtRef(repoRoot, baseRef),
    getFileHashesAtRef(repoRoot, appRef),
    getFileHashesAtRef(repoRoot, upstreamRef),
    getFileChanges(repoRoot, baseRef, appRef),
    getFileChanges(repoRoot, baseRef, upstreamRef),
    followHistory ? listMovesInHistory(repoRoot, baseRef, upstreamRef) : undefined,
  ]);
  const upstreamHistoryMoves = historyMoves && renamePath ? movesFromRenamedBase(historyMoves, renamePath) : historyMoves;
  return { base, app, upstream, appChanges, upstreamChanges, upstreamHistoryMoves };
}

/** One path's classification, before the fields every file carries. */
type Verdict = Pick<AnalyzedFile, 'status' | 'resolution'> &
  Pick<Partial<AnalyzedFile>, 'renamedFrom' | 'movedTo' | 'oldCopy' | 'upstreamChanged' | 'upstreamOnly'>;

/**
 * Whether the protection of `oldPath` moved with the file: its entry is the file itself (a managed file has one of its
 * own), or a folder upstream has no file left under. A path protected by its name alone has no entry to move.
 */
function entryMoved(oldPath: string, trees: Trees, { entries }: Protection): boolean {
  if (!entries || isManagedFile(oldPath)) return true;
  const holding = [...entries.ignored, ...entries.pinned].filter((entry) => isUnderAnyFolder(oldPath, [entry]));
  return holding.some((entry) => normalizeEntry(entry) === oldPath || ![...trees.upstream.keys()].some((path) => isUnderAnyFolder(path, [entry])));
}

/**
 * A path upstream moved a file to. A renamed directory (e.g. config/ → shared/) can leave the app's
 * pinned list naming the old path, so the old path's protection counts for the new one when its entry
 * moved ({@link entryMoved}). A file that left protection arrives as upstream has it, and an edited
 * copy stays at the old path for the app to port. `appMoved` holds the app's moves ({@link appMoves}).
 */
function classifyMove(path: string, oldPath: string, trees: Trees, protection: Protection, appMoved: ReadonlyMap<string, string>): Verdict {
  const { base, app, upstream } = trees;
  const differsAtPath = app.get(path) !== upstream.get(path);
  const ownAtPath = app.has(path) && differsAtPath;
  const isProtected = (entry: string) => protection.isIgnored(entry) || protection.isPinned(entry);
  const edited = app.has(oldPath) && app.get(oldPath) !== base.get(oldPath);
  if (isProtected(oldPath) && !isProtected(path) && !entryMoved(oldPath, trees, protection)) {
    const oldCopy = edited ? 'stays' : app.has(oldPath) ? 'deleted' : 'absent';
    // The app's own file at the new path: a conflict, as for any path both sides added.
    if (ownAtPath) return { status: 'diverged', resolution: 'merge', renamedFrom: oldPath, oldCopy };
    return { status: oldCopy === 'deleted' ? 'renamed' : 'behind', resolution: 'take', renamedFrom: oldPath, oldCopy };
  }
  // A template copy the app never edited follows upstream's move: the app has nothing of its own to keep. So does
  // one a listed pin held, moved to a path its name alone pins: there the pin holds only the app's edits.
  const editsOnly = protection.isPinned(path) && !holdsUnedited(path, protection);
  const untouched = app.has(oldPath) && app.get(oldPath) === base.get(oldPath) && !ownAtPath;
  const untouchedArrival = untouched && (editsOnly || !holdsUnedited(oldPath, protection));
  if ((isProtected(path) || isProtected(oldPath)) && !untouchedArrival) {
    // The app's copy moves along; with no copy at the old path, the app's version of the new path stays.
    // A copy at both paths leaves git's conflict, so the move never overwrites the app's own file. An ignored
    // path takes no merge: there the app's own file stays, and so does its edited copy at the old path.
    const resolution = !app.has(oldPath) ? 'keep' : !ownAtPath ? 'move' : protection.isIgnored(path) ? 'keep' : 'merge';
    const landing = resolution === 'move' ? app.get(oldPath) : app.get(path);
    // Upstream moved a file the app never touched into (or within) ignored territory.
    const upstreamOnly = protection.isIgnored(path) && app.get(oldPath) === base.get(oldPath) && isReportableIgnored(path);
    // Upstream changed the content beyond the move, and the copy the app keeps differs from it.
    const dropped = resolution !== 'merge' && upstream.get(path) !== base.get(oldPath) && landing !== upstream.get(path);
    return {
      status: 'pinned',
      resolution,
      renamedFrom: oldPath,
      oldCopy: resolution === 'keep' && edited ? 'stays' : undefined,
      upstreamChanged: (dropped && !upstreamOnly) || undefined,
      upstreamOnly: upstreamOnly || undefined,
    };
  }
  // The app edited or moved the old file, or has its own at the new path: a merge at the new path, or a conflict.
  const appTouched = app.has(oldPath) ? app.get(oldPath) !== base.get(oldPath) : appMoved.has(oldPath) && differsAtPath;
  const movedTo = appMoved.get(oldPath) === path ? path : undefined;
  if (appTouched || ownAtPath) return { status: 'diverged', resolution: 'merge', renamedFrom: oldPath, movedTo };
  // With the old path absent in the app (deleted), upstream's file still arrives at the new path.
  return { status: app.has(oldPath) ? 'renamed' : 'behind', resolution: 'take', renamedFrom: oldPath };
}

/**
 * A path upstream did not move, by who changed it since the merge-base; a deletion counts as a
 * change. `appMoved` holds the app's moves ({@link appMoves}).
 */
function classifyPath(path: string, trees: Trees, protection: Protection, appMoved: ReadonlyMap<string, string>): Verdict {
  const [baseHash, appHash, upstreamHash] = [trees.base.get(path), trees.app.get(path), trees.upstream.get(path)];
  const upstreamChanged = upstreamHash !== baseHash;
  // Ignored paths never merge: the app's copy, or its absence, stays wherever upstream changed them.
  if (protection.isIgnored(path)) return { status: 'ignored', resolution: upstreamChanged ? 'keep' : 'none' };
  if (appHash === upstreamHash) return { status: 'identical', resolution: 'none' };
  const pinned = protection.isPinned(path);

  if (!upstreamChanged) {
    // Changed in the app alone: the merge leaves it as the app has it.
    if (appHash === undefined) return { status: 'deleted', resolution: 'none' };
    return { status: baseHash === undefined ? 'local' : pinned ? 'ahead' : 'drifted', resolution: 'none' };
  }
  if (appHash === baseHash) {
    // Changed upstream alone: upstream's version arrives, its deletion included. A pinned copy stays
    // (a masking pin), except under a pin by name alone, which holds only the app's edits, and at a
    // path new in upstream: pinned before its first arrival, as an alignment can ask, upstream's
    // copy arrives as the app's first one. A managed file follows upstream's deletion: the package
    // merge reads only the files upstream still has. A path under a pinned file the app keeps,
    // where upstream made that file a folder, never arrives.
    const underKeptFile = withFolders(path)
      .slice(1)
      .some((folder) => trees.app.has(folder) && protection.isPinned(folder));
    const held = pinned && holdsUnedited(path, protection);
    const kept = underKeptFile || (held && baseHash !== undefined && (upstreamHash !== undefined || !isManagedFile(path)));
    if (kept) return { status: 'behind', resolution: 'keep' };
    return { status: 'behind', resolution: upstreamHash === undefined ? 'remove' : 'take' };
  }
  // Both changed: a pin keeps the app's version, a deletion included (re-adding it would resurface it
  // every upgrade). Unpinned, upstream's change to a file the app moved merges into the moved copy. One
  // to a file the app deleted, or moved to a path that takes no merge, and an app change against
  // upstream's deletion stay git's modify/delete conflict for the review.
  if (pinned) return { status: appHash === undefined ? 'deleted' : 'pinned', resolution: 'keep' };
  const movedTo = appMoved.get(path);
  if (appHash === undefined && movedTo === undefined) return { status: 'behind', resolution: 'take' };
  const takesMerge = movedTo !== undefined && !protection.isIgnored(movedTo) && !protection.isPinned(movedTo);
  return { status: 'diverged', resolution: 'merge', movedTo: takesMerge ? movedTo : undefined };
}

/**
 * The flags of a protected path whose upstream change the upgrade drops. Both sides changed it (a
 * local edit, and upstream content that differs from base): the app wins whole-file, so upstream's
 * hunks are dropped (`upstreamChanged`). An ignored file only upstream changed, added or deleted:
 * nothing local is dropped, but ignored paths never upgrade, so the change would stay unseen
 * (`upstreamOnly`). A protected file the app lacks while the base has it is one the app left out,
 * which stays out unflagged. A protected file only the app changed is plain `ahead`; the pinned
 * counterpart of `upstreamOnly` is the masking pin (`behind`).
 */
function droppedUpstreamChange(path: string, trees: Trees, protection: Protection): Pick<Verdict, 'upstreamChanged' | 'upstreamOnly'> {
  const [baseHash, appHash, upstreamHash] = [trees.base.get(path), trees.app.get(path), trees.upstream.get(path)];
  if (upstreamHash === baseHash || upstreamHash === appHash) return {};
  if (appHash === undefined && baseHash !== undefined) return {};
  const appChanged = appHash !== baseHash;
  const ignored = protection.isIgnored(path);
  if (ignored && !appChanged) return isReportableIgnored(path) ? { upstreamOnly: true } : {};
  return appChanged && (ignored || protection.isPinned(path)) ? { upstreamChanged: true } : {};
}

/** The files the app moved since the merge-base: each old path with its new one. */
function appMoves(trees: Trees): Map<string, string> {
  const moved = new Map<string, string>();
  for (const [path, { status, oldPath }] of trees.appChanges) if (status === 'R' && oldPath) moved.set(oldPath, path);
  return moved;
}

/**
 * Set, in place, what upstream did to a file of the app that no merge brings to it (`unmerged`): the app's copy stays
 * without a conflict. `upstreamChanges` holds upstream's moves after their repair.
 */
function flagUnmerged(files: AnalyzedFile[], trees: Trees, protection: Protection, upstreamChanges: Map<string, FileChange>): void {
  const { base, app, upstream, appChanges } = trees;
  const upstreamMoves = new Map([...upstreamChanges].flatMap(([path, { status, oldPath }]) => (status === 'R' && oldPath ? [[oldPath, path]] : [])));
  const arriving = new Set(files.filter(({ resolution }) => resolution === 'take' || resolution === 'merge').map(({ path }) => path));
  const folderMoves = directoryMoves(upstreamChanges);
  const upstreamFolders = new Set([...upstream.keys()].flatMap((path) => withFolders(path).slice(1)));

  const findUnmerged = (path: string): AnalyzedFile['unmerged'] => {
    const change = appChanges.get(path);
    const ignored = protection.isIgnored(path);
    if (change?.status === 'R' && change.oldPath) {
      const { oldPath } = change;
      const now = upstreamMoves.get(oldPath) ?? oldPath;
      if (now !== oldPath && now !== path && arriving.has(now)) return { kind: 'moved', other: now };
      if (!ignored && !upstream.has(now)) return { kind: 'deleted', other: oldPath };
      const heldBack = [oldPath, now].some((at) => protection.isIgnored(at) || protection.isPinned(at));
      if (!ignored && heldBack && now !== path && upstream.get(now) !== base.get(oldPath)) return { kind: 'changed', other: oldPath };
    }
    if (ignored || base.has(path) || upstream.has(path)) return undefined;
    for (const folder of withFolders(path).slice(1)) {
      const movedTo = folderMoves.get(folder);
      if (movedTo !== undefined) return upstreamFolders.has(folder) ? undefined : { kind: 'folder', other: movedTo || '.' };
    }
  };
  for (const file of files) {
    const unmerged = app.has(file.path) ? findUnmerged(file.path) : undefined;
    if (unmerged) file.unmerged = unmerged;
  }
}

/**
 * Classify every file of the three trees: its status, and its resolution, what the upgrade does with
 * it. Upgrade compares the app at HEAD with upstream, adopt cella's branch (the app side) with the
 * fork's (the upstream side).
 */
export function classifyFiles(trees: Trees, protection: Protection): AnalyzedFile[] {
  const upstreamChanges = new Map(trees.upstreamChanges);
  // Content pairing can cross same-named copies or miss one; a protected move must follow the path.
  repairIncomingRenames(upstreamChanges, {
    basePaths: new Set(trees.base.keys()),
    incomingPaths: new Set(trees.upstream.keys()),
    localPaths: new Set(trees.app.keys()),
    isProtected: (path) => protection.isIgnored(path) || protection.isPinned(path),
    historyMoves: trees.upstreamHistoryMoves,
  });

  // A move within one ignored entry moves nothing in the app, which owns that folder whole: its two paths are read as
  // any other path upstream added and deleted there. One by letter case alone stays a move: a disk may store both as one.
  const withinIgnored = (from: string, to: string) =>
    caseKey(from) !== caseKey(to) &&
    (protection.entries?.ignored.some((entry) => isUnderAnyFolder(from, [entry]) && isUnderAnyFolder(to, [entry])) ?? false);
  const movedFrom = new Map<string, string>();
  for (const [path, { status, oldPath }] of upstreamChanges)
    if (status === 'R' && oldPath && !withinIgnored(oldPath, path)) movedFrom.set(path, oldPath);
  const oldPaths = new Set(movedFrom.values());
  const changed = new Set([...trees.appChanges.keys(), ...upstreamChanges.keys()]);
  const appMoved = appMoves(trees);

  const files = [...new Set([...trees.app.keys(), ...trees.upstream.keys()])].flatMap((path): AnalyzedFile[] => {
    const oldPath = movedFrom.get(path);
    // Old paths of upstream moves are classified at the new path.
    if (oldPath === undefined && oldPaths.has(path)) return [];
    const existsInApp = trees.app.has(path);
    const existsInUpstream = trees.upstream.has(path);
    const verdict: Verdict =
      oldPath !== undefined
        ? classifyMove(path, oldPath, trees, protection, appMoved)
        : !changed.has(path) && existsInApp && existsInUpstream
          ? { status: 'identical', resolution: 'none' }
          : { ...classifyPath(path, trees, protection, appMoved), ...droppedUpstreamChange(path, trees, protection) };
    return [
      {
        path,
        ...verdict,
        isIgnored: protection.isIgnored(path),
        isPinned: protection.isPinned(path),
        existsInApp,
        existsInUpstream,
      },
    ];
  });
  flagUnmerged(files, trees, protection, upstreamChanges);
  return files;
}

/** `path` and every folder above it. */
export function withFolders(path: string): string[] {
  const names = [path];
  for (let dir = dirnameOf(path); dir; dir = dirnameOf(dir)) names.push(dir);
  return names;
}

/** One key for names equal in lowercase and composed form (NFC). */
const caseKey = (name: string) => name.normalize('NFC').toLowerCase();

/**
 * Pairs of an arriving path or folder and another one the merge writes or leaves, equal by {@link caseKey}: a
 * case-insensitive disk stores both as one file. Arriving is every path upstream adds or changes, whatever its
 * resolution, but a path whose change merges where the app moved the file. Two arriving paths pair too: git writes both
 * before the upgrade restores or removes them. A pair the app already holds is none.
 */
export function caseCollisions(trees: Trees, files: AnalyzedFile[]): [arriving: string, other: string][] {
  const mergedAway = new Set(files.filter(({ path, movedTo }) => movedTo !== undefined && movedTo !== path).map(({ path }) => path));
  const leaves = ({ path, resolution, existsInApp }: AnalyzedFile) =>
    existsInApp ? resolution !== 'remove' : resolution === 'take' || resolution === 'move' || (resolution === 'merge' && !mergedAway.has(path));
  const arriving = [...trees.upstream].filter(([path, hash]) => hash !== trees.base.get(path) && !mergedAway.has(path)).map(([path]) => path);
  const oldCopies = files.flatMap(({ renamedFrom, oldCopy }) => (renamedFrom && oldCopy === 'stays' ? [renamedFrom] : []));
  const written = new Map<string, Set<string>>();
  for (const path of [...files.filter(leaves).map((file) => file.path), ...oldCopies, ...arriving])
    for (const name of withFolders(path)) {
      const key = caseKey(name);
      written.set(key, (written.get(key) ?? new Set<string>()).add(name));
    }

  const held = new Set([...trees.app.keys()].flatMap(withFolders));
  const pairs = new Map<string, [string, string]>();
  for (const path of arriving)
    for (const name of withFolders(path))
      for (const other of written.get(caseKey(name)) ?? [])
        if (other !== name && !(held.has(name) && held.has(other))) pairs.set([name, other].sort().join('\0'), [name, other]);
  return [...pairs.values()];
}

/** The text naming each pair of {@link caseCollisions}: upgrade and adopt stop with it, analyze prints it. */
export function caseCollisionText(pairs: [string, string][]): string {
  const list = pairs.map(([arriving, other]) => `${arriving} (arriving) and ${other}`).join(', ');
  return (
    `these paths differ only in letter case, and a case-insensitive disk stores each pair as one file: ${list}. ` +
    'Upgrade and adopt will not run until one path of each pair is renamed or removed.'
  );
}

/** A run's classified files, with the case collisions their merge would leave. */
interface ClassifiedRun {
  files: AnalyzedFile[];
  collisions: [string, string][];
}

/**
 * Flag, in place, each drifted file whose bytes equal upstream's but for the review line (`reviewLineOnly`): the line
 * records who read the app's copy. Only the blobs of drifted files are read.
 */
async function flagReviewLines(repoRoot: string, files: AnalyzedFile[], { app, upstream }: Trees): Promise<void> {
  const drifted = files.flatMap((file) => {
    const [appHash, upstreamHash] = [app.get(file.path), upstream.get(file.path)];
    return file.status === 'drifted' && appHash && upstreamHash && isReviewable(file.path) ? [{ file, appHash, upstreamHash }] : [];
  });
  const blobs = await readBlobs(repoRoot, [...new Set(drifted.flatMap(({ appHash, upstreamHash }) => [appHash, upstreamHash]))]);
  for (const { file, appHash, upstreamHash } of drifted) {
    // latin1 gives every byte a character of its own, where utf8 reads all invalid bytes as one
    const [own, theirs] = [appHash, upstreamHash].map((hash) => withoutMark(blobs.get(hash)?.toString('latin1') ?? hash, file.path));
    if (own === theirs) file.reviewLineOnly = true;
  }
}

/** The files of a run that writes them, rejected when their merge would leave a case collision. */
function rejectCaseCollisions({ files, collisions }: ClassifiedRun): AnalyzedFile[] {
  if (collisions.length > 0) throw new Error(caseCollisionText(collisions));
  return files;
}

/**
 * Size, in place, the upstream changes the upgrade leaves out: the lines upstream changed in each
 * flagged file since the merge-base, and the lines upstream has that a pinned `ahead` file lacks.
 */
async function countUpstreamLines(
  repoRoot: string,
  files: AnalyzedFile[],
  refs: { appRef: string; upstreamRef: string; baseRef: string },
): Promise<void> {
  // One numstat call limited to the flagged paths. A protected file upstream moved gets no count:
  // its numstat at the new path would count the whole file as added.
  const flagged = files.filter((file) => (file.upstreamChanged && !file.renamedFrom) || file.upstreamOnly);
  if (flagged.length > 0) {
    const stat = await getDiffStat(
      repoRoot,
      refs.baseRef,
      refs.upstreamRef,
      flagged.map((file) => file.path),
    );
    for (const file of flagged) {
      const entry = stat.get(file.path);
      if (entry && entry.additions !== null && entry.deletions !== null) {
        file.upstreamChangedLines = entry.additions + entry.deletions;
      } else if (entry) file.upstreamBinary = true;
    }
  }

  // Retroactive signal for pinned `ahead` files (upstream untouched since the merge-base, so the
  // count above cannot fire): lines upstream has that the app lacks, relative to the tips, not the
  // upgrade point. Pinned only; ignored territory is noise by design.
  const stale = files.filter((file) => file.status === 'ahead');
  if (stale.length > 0) {
    // from = upstream, to = app: numstat deletions are upstream lines absent in the app
    const stat = await getDiffStat(
      repoRoot,
      refs.upstreamRef,
      refs.appRef,
      stale.map((file) => file.path),
    );
    for (const file of stale) {
      const deletions = stat.get(file.path)?.deletions;
      if (deletions !== null && deletions !== undefined) file.upstreamLinesAbsent = deletions;
    }
  }
}

/**
 * Classify every file changed between the app and upstream refs from a shared merge-base, in a repo
 * that reaches all three, size the upstream changes the upgrade leaves out, and name the case collisions.
 * `followHistory` pairs the moves of upstream's own commits (see {@link readTrees}).
 */
async function classifyRefs(
  repoRoot: string,
  appRef: string,
  upstreamRef: string,
  baseRef: string,
  protection: Protection,
  followHistory: boolean,
  renamePath?: (path: string) => string,
): Promise<ClassifiedRun & { trees: Trees }> {
  const trees = await readTrees(repoRoot, { appRef, upstreamRef, baseRef }, followHistory, renamePath);
  const files = classifyFiles(trees, protection);
  await countUpstreamLines(repoRoot, files, { appRef, upstreamRef, baseRef });
  return { files, collisions: caseCollisions(trees, files), trees };
}

/** {@link classifyRefs} for adopt, which rejects a case collision. */
export async function analyzeRefs(
  repoRoot: string,
  appRef: string,
  upstreamRef: string,
  baseRef: string,
  protection: Protection,
): Promise<AnalyzedFile[]> {
  return rejectCaseCollisions(await classifyRefs(repoRoot, appRef, upstreamRef, baseRef, protection, false));
}

/**
 * Enrich analyzed files in place with change dates and commit hashes: local-side dates for
 * ahead/drifted, incoming-side dates for behind, and both sides for diverged/pinned.
 */
export async function enrichChangeInfo(
  repoPath: string,
  files: AnalyzedFile[],
  mergeBaseRef: string,
  localRef: string,
  incomingRef: string,
): Promise<void> {
  const appInfo = await getFileChangeInfo(repoPath, mergeBaseRef, localRef);
  const upstreamInfo = await getFileChangeInfo(repoPath, mergeBaseRef, incomingRef);
  const setChanged = (file: AnalyzedFile, info: FileChangeInfo | undefined) => {
    if (!info) return;
    file.changedAt = info.date;
    file.changedTs = info.timestamp;
    file.changedCommit = info.hash;
  };

  for (const file of files) {
    if (file.status === 'identical') continue;

    if (file.status === 'ahead' || file.status === 'drifted') {
      setChanged(file, appInfo.get(file.path));
    } else if (file.status === 'behind') {
      setChanged(file, upstreamInfo.get(file.path));
    } else if (file.status === 'diverged' || file.status === 'pinned' || file.upstreamChanged || file.upstreamOnly) {
      // Diverged/pinned (and protected files incoming changed) carry both sides.
      setChanged(file, appInfo.get(file.path));
      const info = upstreamInfo.get(file.path);
      if (info) {
        file.upstreamChangedAt = info.date;
        file.upstreamChangedTs = info.timestamp;
        file.upstreamCommit = info.hash;
      }
    }
  }
}

/** Protection for the upgrade direction (the app at HEAD, upstream incoming); `--unpinned` pins the managed files alone. */
function upgradeProtection(config: RuntimeConfig): Protection {
  return {
    isIgnored: (path) => isIgnored(path, config),
    isPinned: (path) => (config.unpinned ? isManagedFile(path) : isPinned(path, config)),
    isHeldPin: (path) => (config.unpinned ? isManagedFile(path) : isHeldPin(path, config)),
    entries: { ignored: ignoredEntries(config), pinned: config.unpinned ? [] : (config.pinned ?? []) },
  };
}

/**
 * Classify every file the upgrade compares: the app at `appRef` against upstream at the run's ref, from the merge's base.
 * `appRef` is HEAD, or the commit holding the app with an alignment's word renames applied.
 */
export async function classifyUpgradeRun(config: RuntimeConfig, upstream: UpstreamContext, appRef = 'HEAD'): Promise<ClassifiedRun> {
  const { repoRoot } = config;
  spinnerText('analyzing files...');
  const { trees, ...run } = await classifyRefs(
    repoRoot,
    appRef,
    upstream.ref,
    upstream.mergeRef,
    upgradeProtection(config),
    true,
    upstream.renamePath,
  );
  await flagReviewLines(repoRoot, run.files, trees);
  return run;
}

/** {@link classifyUpgradeRun} for the upgrade, which rejects a case collision. */
export async function classifyUpgrade(config: RuntimeConfig, upstream: UpstreamContext, appRef = 'HEAD'): Promise<AnalyzedFile[]> {
  return rejectCaseCollisions(await classifyUpgradeRun(config, upstream, appRef));
}

/** Counts by status; a changed managed file counts as `managed`, and one that differs in its review line alone as none. */
function summarize(files: AnalyzedFile[]): AnalysisSummary {
  const summary: AnalysisSummary = {
    managed: 0,
    identical: 0,
    ahead: 0,
    local: 0,
    drifted: 0,
    behind: 0,
    diverged: 0,
    pinned: 0,
    ignored: 0,
    deleted: 0,
    renamed: 0,
  };
  for (const file of files) if (!file.reviewLineOnly) summary[file.status !== 'identical' && isManagedFile(file.path) ? 'managed' : file.status]++;
  return summary;
}

/** The result fields analyze and upgrade read off the same classified files. */
export function classifiedResult(files: AnalyzedFile[]): Pick<MergeResult, 'files' | 'summary' | 'protectedConflicts'> {
  const protectedConflicts = files.filter((file) => file.upstreamChanged).map((file) => file.path);
  return { files, summary: summarize(files), protectedConflicts };
}

/**
 * The files upstream moved between paths of different protection while the app's copy at the old path did not move
 * along: a person may have to port that copy.
 */
export function leftProtection(files: AnalyzedFile[]): LeftFile[] {
  return files.flatMap(({ path, renamedFrom, oldCopy, resolution }) => {
    if (!renamedFrom || !oldCopy || oldCopy === 'absent') return [];
    const outcome = resolution === 'keep' ? 'kept' : resolution === 'merge' ? 'conflicts' : 'arrives';
    return [{ from: renamedFrom, to: path, outcome, stays: oldCopy === 'stays' }];
  });
}

/** The files of the app that stay as they are, without a conflict, where upstream moved, deleted or changed what they belong to. */
export function unmergedFiles(files: AnalyzedFile[]): UnmergedFile[] {
  return files.flatMap(({ path, unmerged }) => (unmerged ? [{ path, ...unmerged }] : []));
}

/** Files the upgrade changes from upstream: upstream's copy, its deletion or a merge of both sides. */
export function changedFromUpstream(files: AnalyzedFile[]): AnalyzedFile[] {
  return files.filter((file) => file.resolution === 'take' || file.resolution === 'remove' || file.resolution === 'merge');
}
