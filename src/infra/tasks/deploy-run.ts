// review status:unreviewed

import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { appDescription } from '../lib/deploy/app-description';
import { ApplyNeededError, applyNeeded, descriptionMismatch, readEngineStamp, requireEngineStamp } from '../lib/deploy/applied-engine';
import { describeChanges } from '../lib/deploy/description-diff';
import { type DeployTarget, rolesToReplace } from '../lib/deploy/live-record';
import { mainJobExit } from '../lib/deploy/main-job';
import { loadRunConfig, type RunConfig } from '../lib/deploy/run-config';
import { RunRecorder, runId, runLogKey, runRecordKey, runStartedAt } from '../lib/deploy/run-record';
import { generalConfig } from '../lib/description';
import { resolvePerMode } from '../lib/general-config';
import { actionCommand } from '../lib/operator-actions';
import { getFlag } from '../lib/utils/args';
import { ExitCodeError, errorMessage } from '../lib/utils/errors';
import { buildRelease } from './build-release';
import { type MadeMachine, takeLinksOff } from './clear-machine-links';
import { composeEnv, type MachineEnv, writeEnvFiles } from './compose-env';
import { buildDeployEnv, type DeployEnv } from './deploy-env';
import { bootAccounts, type HeldLease, holdLease, leftovers, readLive, writeRunRecord } from './deploy-state';
import { publishEntryFiles } from './frontend-assets';
import { refreshGeoip } from './geoip-refresh';
import { smokeTest } from './smoke';
import { type SwitchResult, switchToRelease } from './switch-machines';

/** One run's environment, target, retry counter and run id. */
export interface DeployOptions {
  mode: string;
  sha: string;
  /** The retry counter of the environment's line: a raised one deploys the target again, onto new machines. */
  retry: number;
  /** The run's id in its record and on the lease, a scheduled run's that opened both; a new one (start time and target) when not given. */
  run?: string;
}

/** The steps from which a release's machines have booted: their boot accounts say why one did not come up. */
const stepsWithMachines = new Set(['Switch machines', 'Take the links off the new machines', 'Smoke tests']);

/** What a failed deploy says last: the step it stopped at, and where to read the machines' boot accounts only when machines of the release booted. */
export function deployFailureHint(err: unknown, mode: string): { description: string; command?: string } {
  const step = (err as { deployStep?: string } | undefined)?.deployStep;
  const where = step ? `It stopped at "${step}". ` : '';
  if (err instanceof ApplyNeededError) {
    return err.remedy === 'apply'
      ? {
          description: `${where}An apply from a checkout at the target publishes its engine and description, then starts the target again:`,
          command: `${actionCommand('apply')} --mode ${mode}`,
        }
      : {
          description: `${where}No apply deploys a target older than the applied engine: pin a newer release in cella/infra/environments, or roll forward.`,
        };
  }
  if (step && !stepsWithMachines.has(step)) return { description: `${where}Re-running is safe: the live record says what serves.` };
  return {
    description: `${where}Re-running is safe: a role that switched serves the target and is left as it is. The run's record names each new machine's boot account, and "logs" prints a failed one:`,
    command: `${actionCommand('logs')} --mode ${mode}`,
  };
}

export function parseDeployArgs(argv: string[]): DeployOptions {
  const mode = getFlag(argv, '--mode');
  const sha = getFlag(argv, '--sha');
  if (!mode || !sha) throw new Error('Usage: deploy --mode <staging|production> --sha <git-sha> [--retry <n>]');
  if (sha === 'latest' || sha.endsWith(':latest')) throw new Error(`Refusing to deploy non-pinned image tag '${sha}'`);
  const retry = Number(getFlag(argv, '--retry') ?? '0');
  if (!Number.isInteger(retry) || retry < 0) throw new Error('--retry must be a whole number');
  return { mode, sha, retry, run: getFlag(argv, '--run') };
}

/**
 * The whole deploy, in order: the lease, the live record's verdict, the engine image it runs, each role's env file composed, the build, the
 * target's description held against the engine's, the env files written, the switch of every role that does not serve the target, the
 * links taken off the new machines, the frontend entry files, the smoke checks, and boot accounts on failure. It works with the deploy key
 * alone, and touches no Pulumi state, no network and no pool.
 */
export async function runDeploy(opts: DeployOptions, run: RunConfig, env: DeployEnv): Promise<void> {
  // One run, one record: written at the start, after every step and at the end, so a run killed at the job's limit still shows how far it came.
  const recorder = new RunRecorder({
    run: opts.run ?? runId(opts.sha),
    environment: opts.mode,
    target: opts.sha,
    retry: opts.retry,
    now: opts.run ? runStartedAt(opts.run) : undefined,
  });
  const say = (message: string) => {
    recorder.line(message);
    console.info(message);
  };
  let recordUnwritable = false;
  const persist = () =>
    writeRunRecord(run, recorder.record(), recorder.log()).catch((err) => {
      if (!recordUnwritable) console.info(`[deploy] the record of run ${recorder.record().run} could not be written: ${errorMessage(err)}`);
      recordUnwritable = true;
    });
  say(`[deploy] run ${recorder.record().run}: ${opts.sha} to ${opts.mode} (retry ${opts.retry})`);
  await persist();

  let lease: HeldLease | undefined;
  const step = async <T>(title: string, work: () => T | Promise<T>): Promise<T> => {
    // A run without the lease must change nothing more: another run may hold the environment now.
    if (lease?.lost)
      throw new Error(`this run no longer holds the lease before "${title}" (another run took it, or it ended unrenewed): this run stops`);
    console.info(`\n=== ${title} ===`);
    const startedAt = Date.now();
    try {
      const value = await work();
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      recorder.step(title, seconds, 'ok');
      say(`[deploy] ${title}: ok (${seconds}s)`);
      await persist();
      return value;
    } catch (err) {
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      recorder.step(title, seconds, 'error');
      recorder.line(`[deploy] ${title}: failed (${seconds}s): ${errorMessage(err)}`);
      if (err instanceof Error) Object.assign(err, { deployStep: title });
      throw err;
    }
  };

  // Each role's env object and boot account, as the compose step wrote them; cleared at the end of the run whatever stopped it.
  let envs: MachineEnv[] | undefined;
  const switched: SwitchResult[] = [];
  const kept: SwitchResult[] = [];
  const made = (): MadeMachine[] => [
    ...switched.map(({ role, machine }) => ({ role, machine })),
    ...kept.map(({ role, machine }) => ({ role, machine, kept: true })),
  ];
  let linksCleared = false;
  let unchanged = false;
  let outcome: 'ok' | 'error' = 'ok';
  let failure: unknown;
  try {
    lease = await step('Acquire the lease', () => holdLease(run, recorder.record().run));
    // The live record decides what this run does: every role that serves the target, under the same retry counter and rotation, is left
    // as it is, so running the same deploy twice changes nothing.
    const { live, target, pending } = await step('Read the live record', async () => {
      const live = await readLive(run);
      const target: DeployTarget = { sha: opts.sha, retry: opts.retry, rotation: live.rotation };
      const pending = rolesToReplace(
        live.record,
        live.roles.map((role) => role.role),
        target,
      );
      const retired = Object.keys(live.record.roles).filter((role) => !live.roles.some((declared) => declared.role === role));
      const serves = pending.length === 0 && retired.length === 0;
      // A run that failed after its switches left work every role serving the target hides: the steps after the switch run again.
      const left = serves ? await leftovers(run, { roles: live.roles, record: live.record, sha: opts.sha, frontendBucket: env.frontendBucket }) : [];
      unchanged = serves && left.length === 0;
      say(
        unchanged
          ? `[deploy] every role serves ${opts.sha.slice(0, 10)} (retry ${opts.retry}, rotation ${live.rotation}): unchanged`
          : serves
            ? `[deploy] every role serves ${opts.sha.slice(0, 10)}; an earlier run left ${left.join(', ')}`
            : `[deploy] to switch: ${[...pending, ...retired.map((role) => `${role} (retired)`)].join(', ')}`,
      );
      return { live, target, pending };
    });

    if (!unchanged) {
      // Nothing of the release is needed to refuse a run outside the engine image, or a runtime value that is owed: both stop the run
      // before a builder is made, and the apply or storing the value starts it again.
      const stamp = await step('Check the engine', () => requireEngineStamp(readEngineStamp(), opts.mode));
      // Each role's env file, composed in memory: a value that is owed, not one line or holds `'` stops the run here.
      const files = await step('Check runtime secrets', () => composeEnv(run));

      // The release's archives and frontend files: a builder machine makes the missing ones and writes them through links, then the release's
      // entry files wait in a folder of their own for the publish below. No app code runs beside the deploy key.
      // A manifest or a GeoIP file stored before the last key rotation is made again: a lost deploy key could have written it.
      const { keysRotatedAt } = live;
      const distDir = env.frontendBucket ? await mkdtemp(join(tmpdir(), 'release-')) : undefined;
      const manifest = await step('Build the release', () =>
        buildRelease(run, { sha: opts.sha, buildImages: env.buildImages, services: env.enabledServices, distDir, keysRotatedAt }),
      );

      // The engine composes, boots and switches as its own description says: a target that describes the app otherwise ends the run
      // before any env file is written.
      await step('Check the description', async () => {
        const { describes, description } = manifest;
        // The paths only name the change: without them the run ends apply needed all the same, with the two hashes.
        const changes =
          describes && description !== stamp.descriptionHash
            ? await appDescription().then(
                (engine) => describeChanges(engine, describes),
                () => [],
              )
            : [];
        const owed = descriptionMismatch(stamp, opts.sha, description, changes);
        if (owed) throw owed;
        say(`[deploy] ${opts.sha.slice(0, 10)} describes the app as the applied engine does`);
      });

      // The deploy writes no value of the app's: the apply makes them, and `identities` the uploads key. Here it writes each role's env
      // file, which only it reads.
      const written = await step('Compose runtime env', () => writeEnvFiles(run, opts.sha, files));
      envs = written;

      // GeoIP databases live in the public bucket, not the image: a first deploy fills the prefix, later ones refresh it
      // once a month. Best-effort: a DB-IP or bucket hiccup must never block a release, the API only loses the country line.
      const { publicBucket } = env;
      if (publicBucket) {
        await step('Ensure GeoIP data', async () => {
          try {
            await refreshGeoip({ bucket: publicBucket, region: run.region, maxAgeDays: 35, keysRotatedAt });
          } catch (err) {
            say(`[deploy] GeoIP data refresh skipped: ${errorMessage(err)}`);
          }
        });
      }

      try {
        await step('Switch machines', () =>
          switchToRelease(run, { roles: live.roles, pending, record: live.record, target, manifest, envs: written, switched, kept }),
        );
      } catch (err) {
        say("[deploy] a switch failed; reading the release's boot accounts");
        // This run's own keys: an account an earlier attempt at the same commit uploaded names another boot.
        const accounts = await bootAccounts(run, written).catch((diagErr) => {
          say(`[deploy] the boot accounts could not be read: ${errorMessage(diagErr)}`);
          return undefined;
        });
        if (accounts) {
          recorder.boot(accounts);
          for (const account of accounts) {
            say(
              `[deploy] ${account.service}: ${account.key ? `${account.failed ? 'boot failed' : 'booted'} (${account.key})` : 'no account of this release: its agent has not finished'}`,
            );
          }
        }
        throw err;
      }
      // Each new machine fetched its env file and archives: once its boot account arrived, its user data keeps no link and its env file goes.
      await step('Take the links off the new machines', async () => {
        await takeLinksOff(run, { envs: written, machines: made(), wait: true });
        linksCleared = true;
      });

      // Strictly after the switches, so users only load the new entry files once every pool serves the new release. Skipped for a frontend-less registry.
      const { frontendBucket } = env;
      if (frontendBucket && distDir) {
        const retentionDays = resolvePerMode(generalConfig.assets.retentionDays, run.mode);
        await step('Publish frontend entry files', () =>
          publishEntryFiles({ distDir, bucket: frontendBucket, region: run.region, sha: opts.sha, retentionDays }),
        );
      }
      await step('Smoke tests', () =>
        smokeTest({
          sha: opts.sha,
          services: env.enabledServices,
          // The primary role owns smoke's aggregate-health and OpenAPI checks, with no service-name literal.
          primary: env.primaryRole,
          // A provided-but-unreadable dist is a hard failure in smoke, so a frontend-less registry omits it.
          dist: distDir ? resolve(distDir, 'index.html') : undefined,
          apex: env.apexUrl,
        }),
      );
    }
  } catch (err) {
    outcome = 'error';
    failure = err;
    throw err;
  } finally {
    // Whatever stopped the run before its step did, no env file outlives it and no machine of it keeps a link.
    if (envs && !linksCleared) {
      await takeLinksOff(run, { envs, machines: made(), wait: false }).catch((err) =>
        say(`[deploy] the links stay until they end, the env files until the bucket's rule: ${errorMessage(err)}`),
      );
    }
    await lease?.release().catch((err) => say(`[deploy] lease release failed: ${errorMessage(err)}`));
    // A required secret or an apply owed ends the run blocked, not failed: the operator stores it or applies, then the same target.
    const blocked = failure instanceof ExitCodeError && failure.exitCode === mainJobExit.blocked;
    const ended = failure instanceof ApplyNeededError ? applyNeeded : blocked ? 'blocked' : 'failed';
    recorder.finish(outcome === 'ok' ? (unchanged ? 'unchanged' : 'deployed') : ended, outcome === 'ok' ? undefined : errorMessage(failure));
    const runOf = recorder.record().run;
    await persist();
    if (!recordUnwritable)
      console.info(`[deploy] record of run ${runOf}: s3://${run.naming.bootDiagBucket}/${runRecordKey(runOf)} (log: ${runLogKey(runOf)})`);
  }
}

/** Entry called by deploy.ts: loads the run's config once, which every step works from. */
export async function main(argv: string[]): Promise<void> {
  const opts = parseDeployArgs(argv);
  const run = await loadRunConfig(opts.mode);
  await runDeploy(opts, run, buildDeployEnv(run.appConfig));
}
