// review:unreviewed

import { type EngineStamp, readEngineStamp } from '../lib/deploy/applied-engine';
import { mainJobExit } from '../lib/deploy/main-job';
import { RepositoryReadRejected } from '../lib/deploy/repository-key';
import { RunRecorder, runId } from '../lib/deploy/run-record';
import { type ScheduledEffects, scheduledVerdict } from '../lib/deploy/scheduled-run';
import { deploysReleasesOnly, fullCommitPattern, type RemoteRef, releaseRejection } from '../lib/deploy/target';
import { leaseOwnerOfRun } from '../lib/stack/control-store';
import { printFailureHint } from '../lib/utils/cli-output';
import { ExitCodeError, errorMessage } from '../lib/utils/errors';
import { isRecord } from '../lib/utils/guards';
import { deploy, deployFailureHint } from './deploy-run';
import { type MainJobScope, type RepositoryReads, repositoryReads, scheduledEffects } from './main-job-reads';

type DeployKey = MainJobScope['key'];

/** The deploy key as the definition hands it: the engine folder's copy in `DEPLOY_KEY_JSON`. */
function deployKey(env: NodeJS.ProcessEnv): DeployKey | undefined {
  if (!env.DEPLOY_KEY_JSON) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(env.DEPLOY_KEY_JSON);
  } catch {
    // JSON.parse quotes the text it rejects, which is the key.
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const { accessKey, secretKey } = parsed;
  return typeof accessKey === 'string' && accessKey && typeof secretKey === 'string' && secretKey ? { accessKey, secretKey } : undefined;
}

/**
 * One run of the main job, by the engine image the last apply published, to the environment its stamp names. A start by hand sets the
 * target, `TARGET_SHA` under the retry counter `RETRY`. A run the schedule started sets neither: it finds the target as the
 * environments file at the head of the default branch names it, and deploys it, under the lease, only when no run record has that target
 * and counter (lib/deploy/scheduled-run.ts); otherwise it ends deployed with the line that says why. Where the environment deploys
 * releases only, the release check (`releaseRejection`, lib/deploy/target.ts) passes before the deploy starts, as no code of the target has
 * run yet; the rule is read from the image, never from a value a start call can set. The deploy runs in this process, on `env`, which is
 * the process's own.
 * Resolves to the run's exit code (lib/deploy/main-job.ts): deployed, the target serving already included; blocked, when a
 * required secret the operator owes or an apply stopped it, which its record names; or failed, a scheduled run that could not read its
 * target included. A run outside an engine image has no stamp and ends failed.
 */
export async function mainJob(env: NodeJS.ProcessEnv): Promise<number> {
  let stamp: EngineStamp | undefined;
  try {
    stamp = readEngineStamp();
  } catch (error) {
    console.error(`[main-job] ${errorMessage(error)}`);
    return mainJobExit.failed;
  }
  const key = deployKey(env);
  const projectId = env.SCW_DEFAULT_PROJECT_ID ?? '';
  if (!stamp || !key) {
    console.error('The main job needs its engine stamp and the deploy key.');
    return mainJobExit.failed;
  }
  const { mode } = stamp;
  const scope = { mode, key, projectId };
  const repository = repositoryReads(scope);
  // The start to the second: the stamp of the run's id, and its record's start.
  const started = new Date(Math.floor(Date.now() / 1000) * 1000);
  if (env.TARGET_SHA) {
    const retry = env.RETRY && /^\d+$/.test(env.RETRY) ? Number(env.RETRY) : 0;
    return deployTarget(env, { scope, repository, sha: env.TARGET_SHA, retry, run: runId(env.TARGET_SHA, started), started });
  }
  let effects: ScheduledEffects | undefined;
  let run: string | undefined;
  try {
    effects = await scheduledEffects(scope, repository);
    const verdict = await scheduledVerdict(mode, effects, started);
    if ('done' in verdict) {
      console.info(`[main-job] ${mode}: ${verdict.done}`);
      return mainJobExit.deployed;
    }
    ({ run } = verdict);
    console.info(`[main-job] ${mode}: ${verdict.deploy.source} has no run under retry ${verdict.deploy.retry}: run ${run} deploys it`);
    const { sha, retry } = verdict.deploy;
    const scheduled = effects;
    // The record this run opened ends with the reason: the schedule starts no target twice, and `logs` says why.
    const rejected = async (why: string) => {
      const recorder = new RunRecorder({ run: verdict.run, environment: mode, target: sha, retry, now: started });
      recorder.finish('failed', why);
      await scheduled.writeRecord(recorder.record());
    };
    return await deployTarget(env, { scope, repository, sha, retry, run, started, refs: verdict.refs, rejected });
  } catch (error) {
    console.error(`[main-job] ${mode}: starts nothing, as ${errorMessage(error)}`);
    return mainJobExit.failed;
  } finally {
    // The deploy took the lease over and released it; this one is for a deploy that ended before it took it.
    if (run) await effects?.releaseLease(leaseOwnerOfRun(run)).catch(() => undefined);
  }
}

interface DeployTargetOptions {
  scope: MainJobScope;
  repository: RepositoryReads;
  sha: string;
  retry: number;
  /** The run's id, a scheduled run's whose record and lease it opened. */
  run: string;
  started: Date;
  refs?: RemoteRef[];
  /** Ends the record a scheduled run opened, with the reason its target does not deploy. */
  rejected?: (why: string) => Promise<void>;
}

/**
 * The release check of a target, on the refs its scheduled run found it with or else the repository's.
 * @throws when the repository cannot be read.
 */
async function targetRejection(opts: DeployTargetOptions): Promise<string | undefined> {
  const { scope, repository, sha } = opts;
  const refs = opts.refs ?? (await repository.releaseRefs());
  return releaseRejection({
    environment: scope.mode,
    sha,
    refs,
    onDefaultBranch: () => repository.onDefaultBranch(sha),
    packageJson: () => repository.packageJson(sha),
  });
}

/**
 * Deploy one target, after the release check where the environment deploys releases only. The deploy key moves into `SCW_*`, the one
 * key the deploy reads, and its JSON copy leaves the env first.
 */
async function deployTarget(env: NodeJS.ProcessEnv, opts: DeployTargetOptions): Promise<number> {
  const { scope, sha, retry } = opts;
  const { mode, key } = scope;
  if (!fullCommitPattern.test(sha)) {
    console.error(`The main job deploys a full commit id, and TARGET_SHA '${sha}' is none.`);
    return mainJobExit.failed;
  }
  console.info(`[main-job] ${mode}: ${sha} (retry ${retry})`);
  if (deploysReleasesOnly(mode)) {
    const rejection = await targetRejection(opts).catch((error: unknown) =>
      error instanceof RepositoryReadRejected ? error.message : `the release check could not read the repository: ${errorMessage(error)}`,
    );
    if (rejection) {
      console.error(`[main-job] ${rejection}`);
      await opts.rejected?.(rejection);
      return mainJobExit.failed;
    }
  }
  delete env.DEPLOY_KEY_JSON;
  Object.assign(env, { SCW_ACCESS_KEY: key.accessKey, SCW_SECRET_KEY: key.secretKey });
  try {
    // The live record names its writer by the target, as an operator's writes name the operator.
    await deploy({ mode, sha, retry, run: opts.run, start: opts.started, writer: `job:${sha.slice(0, 10)}` });
  } catch (error) {
    printFailureHint(errorMessage(error), deployFailureHint(error, mode));
    // A run that ended blocked or apply needed keeps its exit code: the apply and `logs` tell it from a failure.
    if (error instanceof ExitCodeError && error.exitCode === mainJobExit.blocked) {
      console.info('[main-job] blocked: the record names what is owed, a runtime value or an apply; no scheduled run starts this target again');
      return mainJobExit.blocked;
    }
    return mainJobExit.failed;
  }
  console.info('[main-job] deployed');
  return mainJobExit.deployed;
}
