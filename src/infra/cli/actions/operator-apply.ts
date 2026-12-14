// review status:unreviewed

import { spawn } from 'node:child_process';
import { shutOutOfBuckets } from '../../lib/scaleway/bucket-admission';
import { describeKey } from '../../lib/scaleway/operator-identity';
import { appPrincipalNames } from '../../lib/scaleway/principals';
import { stateKeyOf } from '../../lib/scaleway/s3-client';
import { createSecretManagerClient } from '../../lib/scaleway/scaleway-secret-manager';
import { makeControlClient, readObjectEtag, stateBucket } from '../../lib/stack/control-store';
import { appBucketResources } from '../../lib/stack/kept-resources';
import { checkpointKey } from '../../lib/stack/pending-operations';
import { parseOrphanedDeletes, pruneOrphanedDeletes, runPulumiUpWithHint } from '../../lib/stack/pulumi-up';
import { exitCodeOf } from '../../lib/utils/child-exit';
import { checkMark, pc, warningMark } from '../../lib/utils/cli-output';
import { engineTaskCommand } from '../../lib/utils/engine-task';
import { errorMessage } from '../../lib/utils/errors';
import { debugFile, repoRoot } from '../../lib/utils/paths';
import { ensureDatabaseForStack } from '../../tasks/ensure-database';
import { ensureSecrets } from '../../tasks/ensure-secrets';
import { type PublishedEngine, pruneEngines, recordAppliedEngine } from '../../tasks/publish-engine';
import { confirm } from '../prompts/back';
import { forgetOperatorKey } from '../session';
import { acquireStackLockOrEnd, endAction, type InfraContext, openStack } from '../shared';
import { adoptKept } from './adopt-kept';
import { acquireOperatorKey, type OperatorKey } from './operator-unlock';
import { askToApply, type ReviewedPlan, showPlan } from './plan';

export interface OperatorApplyOptions {
  /** Operation name recorded in the lease (e.g. 'apply', 'expose-db'). */
  operation: string;
  /**
   * Config mutation applied after the lease is held, right before `pulumi up`.
   * Returns an alternate `--config-file` for the `up`, or undefined to converge the committed config. A throw ends the run before the `up`.
   */
  prepare?: (env: NodeJS.ProcessEnv, stack: string) => string | undefined | Promise<string | undefined>;
  /**
   * Apply only a plan the operator confirmed: show it (`pulumi preview --diff --refresh`) under the lock and ask once before `up`, which
   * then refreshes as the plan did and skips its own preview. Declining ends the run with `completed: false`.
   */
  confirmPlan?: boolean;
  /**
   * With `confirmPlan`, the plan the operator confirmed before this run took its privileged key and the lock. It is applied without a second
   * question for as long as the state it was computed from stands; a state that changed since is planned and confirmed again under the lock.
   */
  reviewed?: ReviewedPlan;
  /** The engine image this apply published: the `up` points the main job at it, and `applied.json` records it once the `up` completed. */
  engine?: PublishedEngine;
}

export interface OperatorApplyResult {
  env: NodeJS.ProcessEnv;
  stack: string;
  /** False when the operator declined the retry loop before `up` converged. */
  completed: boolean;
  /** True when the operator declined the plan under the lock, before any `up` ran. */
  declined?: boolean;
  /** True when, after a completed `up`, the database roles could not be made or one holds a privilege outside its level. */
  databaseFailed: boolean;
}

/** One infra task under the lock, as a child that leaves the event loop free, so the stack lease keeps renewing while it runs. */
async function infraTask(env: NodeJS.ProcessEnv, task: string, words: string[]): Promise<{ status: number }> {
  const [command, ...args] = engineTaskCommand(repoRoot, task, words);
  return { status: await exitCodeOf(spawn(command, args, { cwd: repoRoot, env, stdio: 'inherit' })) };
}

/**
 * The operator apply shared by `apply`, the DB access actions, and seeding, on the operator key the caller holds, in order: take the
 * lease, apply the caller's config mutation, hold the plan against what the operator confirmed, then `pulumi up` with an orphan-prune/retry
 * loop. The caller checks the identities before: an `up` would fail on one that differs halfway.
 * Returns the provider env and stack for reading outputs after the lock releases, and exits the process on hard failures before the `up` loop.
 */
export async function runOperatorApply(context: InfraContext, operator: OperatorKey, opts: OperatorApplyOptions): Promise<OperatorApplyResult> {
  const { projectId, appConfig } = context;

  const { stack, env } = openStack(context, operator);
  if (opts.engine) env.INFRA_ENGINE_IMAGE = opts.engine.image;

  // Lock the stack through the control bucket to exclude concurrent operators and CI. The finally below releases it on every exit path.
  // The state side names this project: the operator key is made in one environment's project and serves them all.
  const stateKey = stateKeyOf(operator, projectId);
  const stateS3 = await makeControlClient(appConfig.s3.region, stateKey.accessKey, stateKey.secretKey);
  const stackLock = await acquireStackLockOrEnd({
    appConfig,
    accessKey: stateKey.accessKey,
    secretKey: stateKey.secretKey,
    stack,
    operation: opts.operation,
  });

  /** Why a plan confirmed before the lock may no longer hold; empty when the state it was computed from stands. A state that cannot be compared counts as changed. */
  const changesSinceReview = async (reviewed: ReviewedPlan): Promise<string[]> => {
    if (reviewed.checkpoint === undefined) return ['the state bucket could not be read when it was made'];
    try {
      const checkpoint = await readObjectEtag(stateS3, stateBucket(appConfig.slug), checkpointKey(stack));
      return checkpoint === reviewed.checkpoint ? [] : ['the Pulumi state changed'];
    } catch (error) {
      return [`the state bucket could not be read (${errorMessage(error)})`];
    }
  };

  let completed = false;
  let databaseFailed = false;
  try {
    // An errored certificate leaves the state and Scaleway here. The `up` makes it anew behind its DNS gate; certificates are the apply's.
    console.info(pc.dim('\n→ Clearing errored load balancer certificates (repair-certs)…'));
    const repair = await infraTask(env, 'repair-certs', ['--stack', stack]);
    if (repair.status !== 0) {
      console.error(`${warningMark} repair-certs failed (exit ${repair.status}). Nothing applied.`);
      endAction(repair.status ?? 1);
    }

    // An app bucket made by hand under its declared name joins the stack here, where the `up` would fail to make it again.
    try {
      await adoptKept({
        appConfig,
        projectId,
        secretKey: operator.secretKey,
        stateKey,
        stackName: stack,
        childEnv: env,
        kept: appBucketResources(appConfig),
      });
    } catch (error) {
      console.error(`${warningMark} Could not adopt the app's buckets (${errorMessage(error)}). Nothing applied.`);
      endAction(1);
    }

    const configFile = await opts.prepare?.(env, stack);

    if (opts.confirmPlan) {
      // Read under the lease: another apply's `up` since the review changes what this one does, and the plan made before it no longer holds.
      const outdated = opts.reviewed ? await changesSinceReview(opts.reviewed) : undefined;
      if (outdated?.length === 0) {
        console.info(pc.dim('\nThe stack is as the confirmed plan found it.'));
      } else {
        if (outdated) console.warn(`\n${warningMark} The confirmed plan may no longer hold: ${outdated.join(' and ')}. The plan as it stands now:`);
        const status = showPlan(env, stack, configFile);
        if (status !== 0) {
          console.error(`${warningMark} pulumi preview exited ${status}; nothing applied.`);
          endAction(status);
        }
        if (!(await askToApply(context.environment))) {
          console.info('Declined; nothing applied.');
          return { env, stack, completed: false, declined: true, databaseFailed };
        }
      }
    }

    // `pnpm cella infra --debug-provider` (or INFRA_DEBUG_PROVIDER=true) keeps the engine and provider log of the up under cella/infra/.debug/
    // for a post-mortem.
    const debugProvider = process.argv.includes('--debug-provider') || process.env.INFRA_DEBUG_PROVIDER === 'true';
    const debugLogPath = debugProvider ? debugFile(opts.operation, 'log') : undefined;

    if (stackLock.lost) {
      console.error(
        `${warningMark} This run no longer holds the lease (another run took it, or it ended unrenewed); nothing applied. Run "${opts.operation}" again.`,
      );
      endAction(1);
    }
    while (true) {
      const { code, output } = await runPulumiUpWithHint(stack, env, {
        configFile,
        skipPreview: opts.confirmPlan,
        refresh: opts.confirmPlan,
        debugLogPath,
      });
      if (code === 0) {
        completed = true;
        break;
      }
      // A delete 404 leaves only stale Pulumi state: offer to prune it and reconverge.
      const orphans = parseOrphanedDeletes(output);
      if (orphans.length > 0) {
        console.warn(`\n${warningMark} ${orphans.length} resource(s) failed to delete because the live object no longer exists:`);
        for (const urn of orphans) console.warn(`  ${pc.dim('-')} ${urn}`);
        if (
          await confirm({
            message: `Prune ${orphans.length === 1 ? 'this stale entry' : 'these stale entries'} from state and retry pulumi up?`,
            default: true,
          })
        ) {
          pruneOrphanedDeletes(orphans, stack, env);
          continue;
        }
      }
      if (!(await confirm({ message: 'Retry pulumi up?', default: false }))) break;
    }

    // Under the lease, before another apply's `up` can run: the next `up` that publishes no engine keeps the one recorded, so a record
    // that names an engine the definition does not run would put the job back on it.
    if (completed && opts.engine) {
      const { engine } = opts;
      try {
        if (stackLock.lost) throw new Error('this run no longer holds the lease');
        await recordAppliedEngine({ appConfig, stack, projectId, key: operator, engine });
      } catch (error) {
        console.error(
          `${warningMark} The main job runs the engine of ${engine.commit.slice(0, 10)}, and applied.json could not record it (${errorMessage(error)}). Run "${opts.operation}" again.`,
        );
        endAction(1);
      }
      console.info(`${checkMark} Deploy engine updated.`);
      await pruneEngines({ appConfig, projectId, secretKey: operator.secretKey, applied: engine }).catch((error) =>
        console.warn(`${warningMark} The earlier engine images stay in the registry (${errorMessage(error)}).`),
      );
    }

    if (completed) {
      const client = createSecretManagerClient({ secretKey: operator.secretKey, region: appConfig.s3.region, projectId });
      // The database roles and connection strings, then the generated and derived values: made outside the state, after the `up` made any
      // new secret's containers, and under the lease, as a rotation of secrets that ran between would see its passwords overwritten.
      const mismatches = await ensureDatabaseForStack({
        env,
        stack,
        region: appConfig.s3.region,
        projectId,
        secretKey: operator.secretKey,
        log: (message) => console.info(pc.dim(message)),
      }).catch((error) => {
        console.warn(`${warningMark} Could not make or check the database roles and connection strings (${errorMessage(error)}).`);
        return undefined;
      });
      if (mismatches && mismatches.length > 0) {
        console.error(
          `\n${warningMark} The database roles hold privileges outside their level:\n${mismatches.map((line) => `  ✗ ${line}`).join('\n')}`,
        );
      }
      databaseFailed = mismatches === undefined || mismatches.length > 0;
      await ensureSecrets({ client, log: (message) => console.info(pc.dim(message)) }).catch((error) =>
        console.warn(`${warningMark} Could not make the generated secrets (${errorMessage(error)}); run the apply again.`),
      );
    }
  } finally {
    await stackLock.release();
  }
  return { env, stack, completed, databaseFailed };
}

/**
 * True, after saying so, for a member of the operators group whom the bucket policies do not name yet, before the bare 403: the first
 * apply since they joined runs on a key the policies admit, and writes them in.
 */
async function shutOutOfBucketsSaid(context: InfraContext, key: { accessKey: string; secretKey: string }): Promise<boolean> {
  const operator = await describeKey(key).catch(() => undefined);
  if (!operator || operator.bearer === 'application') return false;
  const shutOut = await shutOutOfBuckets({
    appConfig: context.appConfig,
    projectId: context.projectId,
    key,
    principal: `user_id:${operator.bearerId}`,
  }).catch(() => false);
  if (!shutOut) return false;
  const names = appPrincipalNames(context.appConfig.appSlug);
  console.error(
    `${warningMark} The bucket policies of ${context.environment} do not name ${operator.name} yet: the first apply since you joined '${names.operators}' runs on a key of '${names.operator}', or of a member they name, and writes you in. Paste that key.`,
  );
  return true;
}

/** End the action for a key the bucket policies shut out (see {@link shutOutOfBucketsSaid}), dropping it so the next action asks for another. */
export async function endOnShutOutOfBuckets(context: InfraContext, key: { accessKey: string; secretKey: string }): Promise<void> {
  if (!(await shutOutOfBucketsSaid(context, key))) return;
  forgetOperatorKey();
  endAction(1);
}

/** The operator key, asked for again in place while the bucket policies shut its bearer out (see {@link shutOutOfBucketsSaid}). */
export async function acquireAdmittedOperatorKey(context: InfraContext): Promise<OperatorKey> {
  for (;;) {
    const operator = await acquireOperatorKey(context);
    if (!(await shutOutOfBucketsSaid(context, operator))) return operator;
    forgetOperatorKey();
  }
}
