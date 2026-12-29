// review:unreviewed

import { spawnSync } from 'node:child_process';
import { applyRangeFixes } from '../audit/range-fixes';
import type { RuntimeConfig } from '../config/types';
import pc from '../utils/colors';
import { createSpinner, plural, printProgressStep, printStep, spinnerFail, spinnerSuccess, warningMark } from '../utils/display';
import { commitSquash, getConflictedFiles, getCurrentBranch, git, isClean, mergeInProgress, requireUpgradeGit } from '../utils/git';
import { upgradeAlignmentsStep } from './align';
import { applyDirectMerge, settleMerge } from './apply';
import { classifiedResult, classifyUpgrade, leftProtection } from './classify';
import { BehindUpgradePointError, openUpgradeRange, requireUpstreamConfigFollowed, UpstreamConfigChangedError } from './gates';
import { configFile } from './managed-files';
import type { MergeResult } from './model';
import { runPackages } from './package-json-merge';
import { unrelatedFaults } from './protection';
import { buildUpgradeCommitMessage, guardAgainstOpenUpgradePr, shipUpgradeBranch } from './pull-requests';
import { type NextStep, printEngineReports, printNextSteps, printUpgradeComplete, printUpstreamOverrideChanges, readUpstreamReports } from './report';
import { existingUpgradeReviewPage, type ReviewPageReport, reportReviewPage, reviewStep } from './review-page';
import { listRunChanges, printRunChanges, type RunChange } from './run-changes';
import {
  clearReviewStop,
  cutUpgradeBranch,
  discardUnusedUpgradeBranch,
  discardUpgradeBranch,
  holdsCommittedUpgrade,
  isUpgradeBranch,
  recordLeftProtection,
  recordMergeConflicts,
  recordReviewStop,
  rejectBranchWithoutUpgrade,
  reviewStopShown,
  undoUnfinishedMerge,
  upgradeFinishedMerge,
} from './upgrade-branch';
import { recordUpgrade } from './upgrade-point';
import { commitRenamedApp, prepareRenamedRun, readUpgradeStart, renamesDetail } from './upgrade-renames';

/** An upgrade's merge result, with what arrived that decides what runs and the review page the run wrote. */
interface UpgradeRunResult extends MergeResult {
  runChanges: RunChange[];
  reviewPage?: ReviewPageReport;
}

/**
 * Run the standalone `cella upgrade` command, in the app itself so conflicts surface in the IDE.
 * Idempotent: each run advances the upgrade one stage (cut and merge, install and check and commit,
 * ship). The run that merges runs nothing the merge brought, and the run that commits never ships;
 * after conflicts, resolve them and rerun to finish the same merge. Returns 0 when a stage finished,
 * there was nothing to upgrade or the person cancelled, and 1 where a person must act before a
 * rerun can go on.
 */
export async function runUpgradeCommand(config: RuntimeConfig): Promise<number> {
  const { repoRoot } = config;

  // Where an earlier run stopped: a merge to commit or undo, or a committed upgrade to ship.
  const currentBranch = await getCurrentBranch(repoRoot);
  if (isUpgradeBranch(currentBranch)) {
    if (!(await mergeInProgress(repoRoot))) {
      return (await holdsCommittedUpgrade(repoRoot)) ? shipUpgradeBranch(config, currentBranch) : rejectBranchWithoutUpgrade(currentBranch);
    }
    return (await upgradeFinishedMerge(repoRoot)) ? commitUpgradeMerge(config, currentBranch) : undoUnfinishedMerge(config, currentBranch);
  }

  if (!(await isClean(repoRoot))) {
    throw new Error('working directory has uncommitted changes. please commit or stash before upgrading.');
  }
  await requireUpgradeGit(repoRoot);
  const guard = await guardAgainstOpenUpgradePr(config);
  if (guard !== 'continue') return guard === 'rejected' ? 1 : 0;

  const branch = await cutUpgradeBranch(config);
  // A stop shown for a merge that was aborted since says nothing about the merge this run makes
  await clearReviewStop(repoRoot);
  let run: UpgradeRunResult;
  try {
    run = await runUpgrade(config);
  } catch (error) {
    const discarded = await discardUnusedUpgradeBranch(repoRoot, branch).catch(() => false);
    // Tracking a release or branch the last upgrade went past is nothing to upgrade, not a failure.
    // A pinned --ref behind the upgrade point stays an error: the run cannot do what it was asked.
    if (discarded && error instanceof BehindUpgradePointError && !config.ref) return printNothingToUpgrade(config, error);
    throw error;
  }

  // Nothing staged: a fresh cycle never starts on an upgrade branch (those resume or ship), so this one goes.
  if (run.conflicts.length === 0 && !(await mergeInProgress(repoRoot))) {
    await discardUpgradeBranch(repoRoot, branch);
    return printNothingToUpgrade(config, run);
  }
  return commitUpgradeMerge(config, branch.name, run);
}

/**
 * Merge upstream into the current branch and leave the merge staged, conflicts keeping their markers:
 * resolve upstream, gate, classify, apply, merge package.json, record the upgrade point, report.
 * A gate stops the run before anything merges.
 */
export async function runUpgrade(config: RuntimeConfig): Promise<UpgradeRunResult> {
  const { repoRoot } = config;
  createSpinner('starting upgrade...');

  let result: MergeResult;
  let fromUpstream: number;
  try {
    const range = await openUpgradeRange(config);
    const { alignments } = range;
    const faults = await unrelatedFaults(config, repoRoot, [range.upstream.mergeBase, range.upstream.ref]);
    if (faults.length > 0) throw new Error(`${configFile} needs a change before an upgrade:\n${faults.join('\n')}`);
    // Word renames apply to both sides first: from here the run reads the renamed upgrade point and config
    const renamed = await prepareRenamedRun(config, range.upstream);
    const { config: runConfig, upstream } = renamed ?? { config, upstream: range.upstream };
    await requireUpstreamConfigFollowed(runConfig, upstream);

    const files = await classifyUpgrade(runConfig, upstream, renamed?.app);
    if (renamed) {
      await commitRenamedApp(repoRoot, renamed);
      printProgressStep('renames', renamesDetail(renamed));
    }
    const applied = await applyDirectMerge(repoRoot, upstream.ref, upstream.mergeRef, files, runConfig);
    fromUpstream = applied.fromUpstream;
    const staged = await settleMerge(repoRoot, files, applied);
    await runPackages(runConfig, upstream, applied.remainingConflicts);

    const open = [...new Set([...alignments.open, ...alignments.arrived])];
    if (staged) await recordUpgrade(repoRoot, upstream, open);

    result = {
      ...classifiedResult(files),
      conflicts: applied.remainingConflicts,
      autoMergedFiles: applied.autoMergedFiles,
      ...(await readUpstreamReports(runConfig, upstream, files)),
      alignments: { ...alignments, open },
    };
  } catch (error) {
    spinnerSuccess();
    if (error instanceof UpstreamConfigChangedError) {
      printUpstreamOverrideChanges({ upstreamOverrides: error.report });
      console.info();
    }
    throw error;
  }

  if (result.conflicts.length === 0) spinnerSuccess();
  else spinnerFail('upgrade merge completed with conflicts');

  printEngineReports(result, 'merge summary');
  if (config.unpinned) {
    console.info(pc.yellow('⚠ --unpinned: every pinned entry was merged from upstream; keep only what you want.'));
    console.info();
  }

  printUpgradeComplete(result, fromUpstream);
  // A commit of word renames under the merge came from upstream's tables: what it changed is listed with the merge
  const start = await readUpgradeStart(repoRoot);
  const runChanges = await listRunChanges(repoRoot, start);
  const reviewPage = await reportReviewPage(repoRoot, result, 'upgrade', { from: start, paths: runChanges.map((change) => change.path) });

  return { ...result, runChanges, reviewPage };
}

/** Close a run that found nothing to upgrade: already up to date, or upstream behind the last upgrade. */
async function printNothingToUpgrade(config: RuntimeConfig, outcome: UpgradeRunResult | Error): Promise<number> {
  console.info();
  if (outcome instanceof Error) {
    console.info(pc.green('nothing to upgrade: the last upgrade already went past this upstream point.'));
    for (const line of outcome.message.split('\n')) console.info(pc.dim(`  ${line}`));
  } else {
    console.info(pc.green('already up to date with upstream, nothing to upgrade.'));
  }
  const align = await upgradeAlignmentsStep(config, outcome instanceof Error ? undefined : outcome);
  if (align) printNextSteps([align]);
  return 0;
}

/** Conflicted files the `resolve` step lists before it counts the rest. */
const conflictsListed = 10;

/** The review page of this upgrade: the one this run wrote, or on a rerun the one the merge run left. */
async function upgradeReviewStep(config: RuntimeConfig, run?: UpgradeRunResult): Promise<NextStep | undefined> {
  const page = run ? run.reviewPage : await existingUpgradeReviewPage(config.repoRoot);
  return page ? reviewStep(page) : undefined;
}

/** What the diff step says when HEAD is the commit of an upgrade's word renames, under the merge. */
const renameCommitNote = 'HEAD is the rename commit: diff from HEAD^ to see the word renames with the merge';

/** Next steps while an upgrade branch holds conflicts: resolve, read the rename commit with the merge, let a rerun commit, review, align. */
async function conflictSteps(config: RuntimeConfig, conflicts: string[], run?: UpgradeRunResult): Promise<NextStep[]> {
  const listed = conflicts.slice(0, conflictsListed).map((file) => pc.dim(file));
  if (conflicts.length > conflictsListed) listed.push(pc.dim(`+ ${conflicts.length - conflictsListed} more`));
  const renamed = (await readUpgradeStart(config.repoRoot)) === 'HEAD^';
  const steps: Array<NextStep | undefined> = [
    {
      label: 'resolve',
      line: `${plural(conflicts.length, 'conflict')} in your editor, then stage them`,
      details: listed,
    },
    renamed ? { label: 'diff', line: 'git diff --cached HEAD^', details: [pc.dim(renameCommitNote)] } : undefined,
    {
      label: 'finish',
      line: 'pnpm cella upgrade',
      details: [
        pc.dim('commits the upgrade and stops for drift triage'),
        pc.dim('let the rerun commit: a manual `git commit` records a merge commit that bloats the PR'),
      ],
    },
    await upgradeReviewStep(config, run),
    await upgradeAlignmentsStep(config, run),
  ];
  return steps.filter((step): step is NextStep => !!step);
}

/** Run pnpm in the app with its output shown; returns whether it succeeded. */
function runPnpmStep(repoRoot: string, args: string[]): boolean {
  console.info(pc.dim(`running pnpm ${args.join(' ')}...`));
  return spawnSync('pnpm', args, { cwd: repoRoot, stdio: 'inherit' }).status === 0;
}

/** Take the security fixes that fit the app's ranges. An audit without a result or a package left open never stops the upgrade. */
async function fixAdvisories(repoRoot: string): Promise<void> {
  console.info(pc.dim('running pnpm audit...'));
  const fixes = await applyRangeFixes(repoRoot);
  if (!fixes) return printStep('audit', 'no security fixes taken: run `pnpm cella audit` to see why', warningMark);
  if (fixes.fixed.length > 0) printStep('audit', `fixed ${fixes.fixed.join(', ')}`);
  if (fixes.reported.length > 0) printStep('audit', `${fixes.reported.join(', ')} still reported: \`pnpm cella audit fix\``, warningMark);
}

/**
 * Run `pnpm install`, the security fixes and `pnpm check` before committing the merge, so the lockfile
 * and generated files the merge left stale land in the same commit. The install passes `--no-frozen-lockfile`:
 * the merged `package.json` leaves the lockfile stale, and pnpm freezes it under `CI`. Returns
 * false if the install or the check fails (the merge is left in progress to retry).
 */
async function finalizeWorkspace(repoRoot: string): Promise<boolean> {
  if (!runPnpmStep(repoRoot, ['install', '--no-frozen-lockfile'])) return false;
  await fixAdvisories(repoRoot);
  return runPnpmStep(repoRoot, ['check']);
}

/**
 * Commit an in-progress merge on the temporary upgrade branch as one single-parent commit, then stop
 * there for drift triage; shipping is always its own rerun. Stops early, returning 1, while conflicts
 * remain or when `pnpm install` or `pnpm check` fails. `run` is the merge this run made, absent when
 * it resumes an earlier run's merge: a clean merge this run made is staged and left for review,
 * returning 0, before anything it brought runs. A resumed merge whose stop no run recorded stops the same way.
 */
async function commitUpgradeMerge(config: RuntimeConfig, branch: string, run?: UpgradeRunResult): Promise<number> {
  const { repoRoot } = config;
  const conflicts = await getConflictedFiles(repoRoot);
  if (run) {
    await recordMergeConflicts(repoRoot, conflicts);
    await recordLeftProtection(repoRoot, leftProtection(run.files));
  }
  // A first run can end before its stop printed the list: the rerun then stops in its place
  const stops = run !== undefined || (conflicts.length === 0 && !(await reviewStopShown(repoRoot)));
  if (stops) {
    const runChanges = run?.runChanges ?? (await listRunChanges(repoRoot, await readUpgradeStart(repoRoot)));
    printRunChanges('what arrived that decides what runs:', runChanges);
  }

  console.info();
  if (conflicts.length > 0) {
    const where = run ? `on '${branch}'` : `still conflict on '${branch}'`;
    printStep('conflicts', `${plural(conflicts.length, 'file')} ${where}`, warningMark);
    printNextSteps(await conflictSteps(config, conflicts, run));
    if (stops) await recordReviewStop(repoRoot);
    return 1;
  }

  // Stage resolved conflicts and manual edits before tooling that may fail, so they are recorded.
  await git(['add', '-A'], repoRoot);

  if (stops) {
    printStep('review', `the merge is staged on '${branch}': nothing it brought has run yet`, warningMark);
    const start = await readUpgradeStart(repoRoot);
    const steps: Array<NextStep | undefined> = [
      {
        label: 'diff',
        line: start === 'HEAD' ? 'git diff --cached' : `git diff --cached ${start}`,
        details: [
          pc.dim('the whole merge: `pnpm check` runs the merged source, not only the files listed above'),
          ...(start === 'HEAD' ? [] : [pc.dim(renameCommitNote)]),
        ],
      },
      await upgradeReviewStep(config, run),
      {
        label: 'finish',
        line: 'pnpm cella upgrade',
        details: [pc.dim('runs `pnpm install`, takes the security fixes that fit and runs `pnpm check`, then commits the merge')],
      },
      await upgradeAlignmentsStep(config, run),
    ];
    printNextSteps(steps.filter((step): step is NextStep => !!step));
    await recordReviewStop(repoRoot);
    return 0;
  }

  if (!(await finalizeWorkspace(repoRoot))) {
    console.info();
    printStep('checks', '`pnpm install` or `pnpm check` failed', warningMark);
    printNextSteps([
      { label: 'fix', line: 'what failed above', details: [pc.dim(`the merge stays staged on '${branch}'`)] },
      {
        label: 'finish',
        line: 'pnpm cella upgrade',
        details: [pc.dim('commits the upgrade and stops for drift triage')],
      },
    ]);
    return 1;
  }

  // The subject reads MERGE_HEAD, which commitSquash clears; re-stage what install/check touched.
  const message = await buildUpgradeCommitMessage(repoRoot, 'MERGE_HEAD');
  await git(['add', '-A'], repoRoot);
  await commitSquash(repoRoot, message);
  await clearReviewStop(repoRoot);
  console.info();
  printStep('committed', `${message}\n${pc.dim(`on '${branch}', not pushed`)}`);
  const steps: Array<NextStep | undefined> = [
    await upgradeReviewStep(config, run),
    {
      label: 'triage',
      line: 'pnpm cella analyze',
      details: [pc.dim('drift triage: commit any follow-ups on this branch')],
    },
    await upgradeAlignmentsStep(config, run),
    { label: 'ship', line: 'pnpm cella upgrade', details: [pc.dim('pushes the branch and opens the squash-merge PR')] },
  ];
  printNextSteps(steps.filter((step): step is NextStep => !!step));
  return 0;
}
