// review:unreviewed

import { readFile, rm, writeFile } from 'node:fs/promises';
import { defaultBranch } from '../config/load';
import type { RuntimeConfig } from '../config/types';
import pc from '../utils/colors';
import { plural } from '../utils/display';
import {
  branchExists,
  countCommitsBetween,
  createBranchFrom,
  fastForwardBranch,
  getBranchWorktree,
  getCommitInfo,
  getCurrentBranch,
  getMergeBase,
  getTrackingBranch,
  getTrackingStatus,
  git,
  gitPath,
  isAncestor,
  isClean,
  mergeInProgress,
  revParse,
} from '../utils/git';
import { type LeftFile, leftOutcomes, type UnmergedFile, unmergedKinds } from './model';
import { readUpgradePoint, readUpgradePointAtRef } from './upgrade-point';

/** Prefix of the branch each `cella upgrade` run cuts, such as `cella/upgrade/20260702-1430`. */
export const upgradeBranchPrefix = 'cella/upgrade';

/** Whether `branch` is one of the temporary integration branches `cella upgrade` cuts. */
export function isUpgradeBranch(branch: string): boolean {
  return branch.startsWith(`${upgradeBranchPrefix}/`);
}

/** A new branch per upgrade run, so each PR holds that upgrade's upstream changes alone. */
function buildUpgradeBranchName(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `${upgradeBranchPrefix}/${stamp}`;
}

/** The temporary branch an upgrade cycle runs on. */
interface UpgradeBranch {
  /** The freshly cut temporary branch, e.g. `cella/upgrade/20260702-1430`. */
  name: string;
  /** The branch the user was on before the cycle started, 'HEAD' when detached (for cleanup on no-op). */
  startBranch: string;
  /** The commit the user was on before the cycle started (to return to a detached start). */
  startCommit: string;
}

/**
 * Make sure the trunk is current with its remote and return the ref an upgrade cycle cuts its branch
 * from. Compares refs and never checks the trunk out, so this also works from a linked worktree
 * while another worktree has the trunk checked out. A trunk behind its remote is fast-forwarded
 * (or, checked out elsewhere, left alone and the remote-tracking ref used); a diverged trunk stops
 * the run, since a PR against an out-of-date trunk brings avoidable conflicts.
 */
async function resolveCycleStart(repoRoot: string, trunk: string, currentBranch: string): Promise<string> {
  // No local trunk branch to compare: cut from origin's, which `git switch` would have created it from.
  if (!(await branchExists(repoRoot, trunk))) {
    await git(['fetch', '--prune', 'origin'], repoRoot).catch(() => {});
    console.info(pc.dim(`'${trunk}' has no local branch: cutting from 'origin/${trunk}'.`));
    return `origin/${trunk}`;
  }

  const tracking = await getTrackingBranch(repoRoot, trunk);
  if (!tracking) {
    console.info(pc.dim(`'${trunk}' has no tracking branch: skipping the up-to-date check.`));
    return trunk;
  }

  console.info(pc.dim(`comparing '${trunk}' with '${tracking}'...`));
  // Best-effort, so an offline run compares with what is already local.
  await git(['fetch', '--prune', tracking.split('/')[0]], repoRoot).catch(() => {});
  const { ahead, behind } = await getTrackingStatus(repoRoot, trunk);

  if (ahead > 0 && behind > 0) {
    throw new Error(
      `'${trunk}' has diverged from '${tracking}' (${ahead} ahead, ${behind} behind).\n` +
        `Reconcile '${trunk}' with '${tracking}' first (e.g. rebase or reset it), then re-run the upgrade.`,
    );
  }

  if (behind > 0) {
    const worktree = currentBranch === trunk ? null : await getBranchWorktree(repoRoot, trunk);
    if (worktree) {
      console.info(pc.dim(`'${trunk}' is ${behind} behind '${tracking}' but checked out at ${worktree}; leaving it as it is.`));
      return tracking;
    }
    console.info(pc.dim(`fast-forwarding '${trunk}' to '${tracking}' (${behind} behind)...`));
    if (currentBranch === trunk) await git(['pull', '--ff-only'], repoRoot, { skipEditor: true });
    else await fastForwardBranch(repoRoot, trunk, tracking);
    return trunk;
  }

  if (ahead > 0) {
    console.info(pc.dim(`'${trunk}' is ${plural(ahead, 'commit')} ahead of '${tracking}' (unpushed); continuing.`));
  }
  return trunk;
}

/**
 * Bring the trunk up to date and cut a fresh throwaway `cella/upgrade/<stamp>` branch from it, or
 * from HEAD when HEAD builds on the trunk: preflight commits, such as a CLI bump or the renames an
 * alignment asks for, then ride in the upgrade PR from any branch.
 */
export async function cutUpgradeBranch(config: RuntimeConfig): Promise<UpgradeBranch> {
  const { repoRoot } = config;
  const trunk = defaultBranch;
  const startBranch = await getCurrentBranch(repoRoot);
  const startCommit = (await getCommitInfo(repoRoot, 'HEAD')).hash;

  let startPoint = await resolveCycleStart(repoRoot, trunk, startBranch);
  const added = await countCommitsBetween(repoRoot, startPoint, 'HEAD');
  if (added > 0 && (await isAncestor(repoRoot, startPoint, 'HEAD'))) {
    console.info(pc.dim(`cutting from HEAD: the upgrade branch carries the ${plural(added, 'commit')} HEAD has past '${startPoint}'.`));
    startPoint = 'HEAD';
  }

  const deleted = await deleteGoneUpgradeBranches(repoRoot).catch(() => 0);
  if (deleted > 0) console.info(pc.dim(`deleted ${plural(deleted, 'local upgrade branch', 'local upgrade branches')} whose remote branch is gone.`));

  const name = buildUpgradeBranchName();
  console.info(pc.dim(`creating temporary upgrade branch '${name}' from '${startPoint}'...`));
  console.info();
  await createBranchFrom(repoRoot, name, startPoint);
  return { name, startBranch, startCommit };
}

/**
 * Delete the local upgrade branches whose remote branch is gone, as the host deletes it once the PR merges. A branch
 * checked out in any worktree, one without an upstream and one whose remote branch the last fetch still saw stay.
 * A branch git does not delete is skipped. Returns how many went.
 */
async function deleteGoneUpgradeBranches(repoRoot: string): Promise<number> {
  const out = await git(
    ['for-each-ref', '--format=%(refname:short)%00%(upstream:track)%00%(worktreepath)', `refs/heads/${upgradeBranchPrefix}/`],
    repoRoot,
  );
  const gone = out
    .split('\n')
    .map((line) => line.split('\0'))
    .filter(([name, track, worktree]) => name && track === '[gone]' && !worktree)
    .map(([name]) => name);
  let deleted = 0;
  // One at a time: deletions in parallel would race for the packed-refs lock. Only a deletion prints `Deleted branch`.
  for (const name of gone) if (await git(['branch', '-D', name], repoRoot, { ignoreErrors: true })) deleted++;
  return deleted;
}

/**
 * The trunk ref an upgrade branch was cut from, to read its own commits against (`<ref>..HEAD`): the
 * trunk, or its remote-tracking ref when the trunk is behind it. `resolveCycleStart` cuts from
 * `origin` when another worktree holds a stale trunk, and that stale trunk would count origin's
 * newer commits as part of the upgrade branch.
 */
export async function resolveTrunkRef(repoRoot: string, trunk: string): Promise<string> {
  if (!(await branchExists(repoRoot, trunk))) return `origin/${trunk}`;
  const tracking = await getTrackingBranch(repoRoot, trunk);
  return tracking && (await isAncestor(repoRoot, trunk, tracking)) ? tracking : trunk;
}

/**
 * Leave the upgrade branch for the trunk, after shipping it. When another worktree has the trunk
 * checked out, git will not switch to it: detach at the pushed tip. This worktree then keeps the
 * upgrade it shipped and holds no branch, and the upgrade branch can be deleted once its PR lands.
 * Returns where it left HEAD.
 */
export async function returnToTrunk(repoRoot: string, trunk: string): Promise<string> {
  const worktree = await getBranchWorktree(repoRoot, trunk);
  if (worktree) {
    console.info(pc.dim(`'${trunk}' is checked out at ${worktree}; detaching at the pushed tip here...`));
    await git(['switch', '--detach', 'HEAD'], repoRoot);
    return 'detached at the pushed tip';
  }

  console.info(pc.dim(`switching back to '${trunk}'...`));
  await git(['switch', trunk], repoRoot);
  await git(['pull', '--ff-only'], repoRoot, { skipEditor: true }).catch(() => {});
  return `back on '${trunk}'`;
}

/**
 * Return to where the cycle started and drop the throwaway branch. Only for a branch that holds
 * nothing: an up-to-date run, or one that stopped before the merge.
 */
export async function discardUpgradeBranch(repoRoot: string, branch: UpgradeBranch): Promise<void> {
  if (branch.startBranch === 'HEAD') await git(['switch', '--detach', branch.startCommit], repoRoot);
  else await git(['switch', branch.startBranch], repoRoot);
  await git(['branch', '-D', branch.name], repoRoot, { ignoreErrors: true });
}

/**
 * After the merge step threw: drop the throwaway branch when the run stopped before the merge (a
 * gate, an unreachable upstream, a ref that does not resolve), so nothing changed and a rerun
 * starts a fresh cycle (an empty upgrade branch is never shipped). A branch that holds a merge or
 * changes stays as it is. Returns whether the branch was dropped.
 */
export async function discardUnusedUpgradeBranch(repoRoot: string, branch: UpgradeBranch): Promise<boolean> {
  const unused = (await getCurrentBranch(repoRoot)) === branch.name && !(await mergeInProgress(repoRoot)) && (await isClean(repoRoot));
  if (!unused) return false;

  await discardUpgradeBranch(repoRoot, branch);
  const start = branch.startBranch === 'HEAD' ? `at ${branch.startCommit.slice(0, 7)}` : `on '${branch.startBranch}'`;
  console.info(pc.dim(`removed the unused '${branch.name}', back ${start}.`));
  return true;
}

/**
 * Whether the merge in progress is one an upgrade run took past its merge step: the manifest records MERGE_HEAD as the
 * upstream commit. A run stopped by ctrl-c or a throw before the manifest leaves a merge without it. A run stopped
 * after it can end before its stop printed anything, which {@link reviewStopShown} tells.
 */
export async function upgradeFinishedMerge(repoRoot: string): Promise<boolean> {
  // MERGE_HEAD of a release tag names the tag object
  const [recorded, merged] = await Promise.all([readUpgradePoint(repoRoot), revParse(repoRoot, 'MERGE_HEAD^{commit}')]);
  return recorded !== null && recorded === merged;
}

/** The file in the git dir that holds the upstream commit of the merge whose review or conflict stop a run printed. */
const reviewStopFile = 'cella-upgrade-review-stop';

/** Record that this run printed the stop, with the list of what arrived, for the merge in progress. */
export async function recordReviewStop(repoRoot: string): Promise<void> {
  await writeFile(await gitPath(repoRoot, reviewStopFile), `${await revParse(repoRoot, 'MERGE_HEAD^{commit}')}\n`);
}

/** Whether a run printed the stop for the merge in progress: a record of another merge does not count. */
export async function reviewStopShown(repoRoot: string): Promise<boolean> {
  const [record, merged] = await Promise.all([
    readFile(await gitPath(repoRoot, reviewStopFile), 'utf8').catch(() => ''),
    revParse(repoRoot, 'MERGE_HEAD^{commit}'),
  ]);
  return merged !== null && record.trim() === merged;
}

/** The files in the git dir that record a merge for the PR body the shipping run writes: its upstream commit, then a line per file. */
const mergeConflictsFile = 'cella-upgrade-conflicts';
const leftProtectionFile = 'cella-upgrade-left-protection';
const unmergedFile = 'cella-upgrade-unmerged';

/** Record `lines` in the git dir file `name` for the merge in progress, which this run made. */
async function writeMergeRecord(repoRoot: string, name: string, lines: string[]): Promise<void> {
  const merged = await revParse(repoRoot, 'MERGE_HEAD^{commit}');
  if (merged) await writeFile(await gitPath(repoRoot, name), [merged, ...lines].map((line) => `${line}\n`).join(''));
}

/** The lines recorded in `name` for the merge of `upstreamCommit`; undefined without a record of that merge, such as one an older CLI made. */
async function readMergeRecord(repoRoot: string, name: string, upstreamCommit: string): Promise<string[] | undefined> {
  const record = await readFile(await gitPath(repoRoot, name), 'utf8').catch(() => '');
  const [merged, ...lines] = record.split('\n').filter(Boolean);
  return merged === upstreamCommit ? lines : undefined;
}

/** Record the files that conflicted in the merge in progress. */
export function recordMergeConflicts(repoRoot: string, conflicts: string[]): Promise<void> {
  return writeMergeRecord(repoRoot, mergeConflictsFile, conflicts);
}

/** Record the files upstream moved out of protection in the merge in progress. */
export function recordLeftProtection(repoRoot: string, left: LeftFile[]): Promise<void> {
  const lines = left.map(({ from, to, outcome, stays }) => [outcome, stays ? 'stays' : 'deleted', from, to].join('\t'));
  return writeMergeRecord(repoRoot, leftProtectionFile, lines);
}

/** The files upstream moved out of protection in the merge of `upstreamCommit`; undefined without a record of that merge. */
export async function readLeftProtection(repoRoot: string, upstreamCommit: string): Promise<LeftFile[] | undefined> {
  const lines = await readMergeRecord(repoRoot, leftProtectionFile, upstreamCommit);
  return lines?.flatMap((line) => {
    const [recorded, copy, from, to] = line.split('\t');
    const outcome = leftOutcomes.find((known) => known === recorded);
    return outcome && from && to ? [{ from, to, outcome, stays: copy === 'stays' }] : [];
  });
}

/** Record the files of the app that the merge in progress brings upstream's part to neither merged nor as a conflict. */
export function recordUnmerged(repoRoot: string, unmerged: UnmergedFile[]): Promise<void> {
  const lines = unmerged.map(({ path, kind, other }) => [kind, path, other].join('\t'));
  return writeMergeRecord(repoRoot, unmergedFile, lines);
}

/** The files {@link recordUnmerged} recorded for the merge of `upstreamCommit`; undefined without a record of that merge. */
export async function readUnmerged(repoRoot: string, upstreamCommit: string): Promise<UnmergedFile[] | undefined> {
  const lines = await readMergeRecord(repoRoot, unmergedFile, upstreamCommit);
  return lines?.flatMap((line) => {
    const [recorded, path, other] = line.split('\t');
    const kind = unmergedKinds.find((known) => known === recorded);
    return kind && path && other ? [{ path, kind, other }] : [];
  });
}

/** The files that conflicted in the merge of `upstreamCommit`; undefined without a record of that merge. */
export function readMergeConflicts(repoRoot: string, upstreamCommit: string): Promise<string[] | undefined> {
  return readMergeRecord(repoRoot, mergeConflictsFile, upstreamCommit);
}

/** Remove the record of the stop, once the merge is committed. */
export async function clearReviewStop(repoRoot: string): Promise<void> {
  await rm(await gitPath(repoRoot, reviewStopFile), { force: true });
}

/** Whether HEAD holds a committed upgrade: its manifest records another upgrade point than the commit it was cut from. */
export async function holdsCommittedUpgrade(repoRoot: string): Promise<boolean> {
  const cutPoint = await getMergeBase(repoRoot, 'HEAD', await resolveTrunkRef(repoRoot, defaultBranch));
  const [committed, atCut] = await Promise.all([readUpgradePointAtRef(repoRoot, 'HEAD'), readUpgradePointAtRef(repoRoot, cutPoint)]);
  return committed !== atCut;
}

/** Reject shipping an upgrade branch that holds no committed upgrade, such as one a person named like it. */
export function rejectBranchWithoutUpgrade(branch: string): number {
  console.info();
  console.info(pc.yellow(`'${branch}' holds no committed upgrade: \`cella upgrade\` ships only a branch it merged an upgrade on.`));
  console.info(pc.dim(`to upgrade, switch to '${defaultBranch}' and rerun. to keep this branch, rename it out of '${upgradeBranchPrefix}/'.`));
  return 1;
}

/**
 * Handle a merge in progress no upgrade run finished. On a branch without a committed upgrade it is
 * an upgrade run's own, stopped by ctrl-c or a throw: the merge goes, and the branch with it, which
 * would ship empty. On top of a committed upgrade it is a merge of the app's own, left to git: the
 * run returns 1.
 */
export async function undoUnfinishedMerge(config: RuntimeConfig, branch: string): Promise<number> {
  const { repoRoot } = config;
  const trunk = defaultBranch;

  console.info();
  if (await holdsCommittedUpgrade(repoRoot)) {
    console.info(pc.yellow(`'${branch}' has a merge in progress that \`cella upgrade\` did not start.`));
    console.info(pc.dim('finish it with `git commit` or undo it with `git merge --abort`, then rerun to ship.'));
    return 1;
  }

  await git(['merge', '--abort'], repoRoot);
  const position = await returnToTrunk(repoRoot, trunk);
  await git(['branch', '-D', branch], repoRoot, { ignoreErrors: true });
  console.info(pc.yellow(`an earlier run stopped before it finished the merge on '${branch}': undid it and removed the branch.`));
  console.info(pc.dim(`${position}: run \`pnpm cella upgrade\` again to start a fresh upgrade.`));
  return 0;
}
