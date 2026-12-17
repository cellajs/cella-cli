// review:unreviewed

import { PutObjectCommand } from '@aws-sdk/client-s3';
import { bootDiagnosticsPrefix, bootFailed, readBootDiagnostics } from '../lib/deploy/boot-diagnostics';
import { type LiveRecord, readLiveRecordForDeploy } from '../lib/deploy/live-record';
import type { RunConfig } from '../lib/deploy/run-config';
import { type RunBootDiagnostics, type RunRecord, runLogKey } from '../lib/deploy/run-record';
import { putRunRecord } from '../lib/deploy/run-store';
import { type MachineRole, machineRoles } from '../lib/machine-roles';
import { actionCommand } from '../lib/operator-actions';
import { leaseOwnerOfRun, lockKey, readRotations } from '../lib/stack/control-store';
import { acquireLease, installSignalRelease } from '../lib/stack/stack-lease';
import type { MachineEnv } from './compose-env';
import { entryFileNames, publicFrontendFile, releaseEntryPrefix } from './frontend-assets';
import { listRoleMachines } from './switch-machines';

/** The environment's lease as a run holds it: lost once another holder took it or a renewal failed past its end. */
export interface HeldLease {
  release(): Promise<void>;
  readonly lost: boolean;
}

/**
 * Hold the environment's lease for the run, under the run's id: renewed in-process, released on exit or signal. A deploy queues behind
 * another one for a while; a dead holder's lease lapses within its lifetime.
 * @throws when another holder keeps it past the wait
 */
export async function holdLease(run: RunConfig, runId: string): Promise<HeldLease> {
  const operation = 'deploy';
  const result = await acquireLease({
    s3: run.control,
    bucket: run.naming.bootDiagBucket,
    key: lockKey(run.mode),
    owner: leaseOwnerOfRun(runId),
    operation,
    // A scheduled run takes the lease under this deploy's run before it opens the record.
    adopt: true,
    ttlMs: 5 * 60_000,
    renewEveryMs: 60_000,
    waitMs: 10 * 60_000,
    pollMs: 15_000,
    onWait: (held, remainingMs) =>
      console.info(
        `[${operation}] the lease is held by ${held.owner} (${held.operation}, since ${held.acquiredAt}); waiting up to ${Math.ceil(remainingMs / 60_000)} min`,
      ),
    onRenewFailed: (reason, lost) => console.warn(`[${operation}] lease renewal failed: ${reason}${lost ? ' (lease lost)' : ''}`),
  });
  if (!result.acquired) {
    throw new Error(
      `${run.mode} is leased by ${result.held.owner} (operation: ${result.held.operation}, since ${result.held.acquiredAt}). If that run is dead, clear it with \`${actionCommand('unlock')}\`.`,
    );
  }
  const uninstall = installSignalRelease(result.lease, { log: (msg) => console.warn(`[${operation}] ${msg}`) });
  return {
    release: async () => {
      uninstall();
      await result.lease.release();
    },
    get lost() {
      return result.lease.lost;
    },
  };
}

/** The environment's machine roles, the live record, the rotation counter and the time of the last key rotation, none before the first. */
export async function readLive(run: RunConfig): Promise<{ roles: MachineRole[]; record: LiveRecord; rotation: number; keysRotatedAt?: string }> {
  const { naming, zone, projectId } = run;
  const { rotations } = await readRotations(run.control, naming.bootDiagBucket, run.mode);
  const machinesOf = (role: string) => listRoleMachines(run.key, { zone, projectId, naming, role });
  const record = await readLiveRecordForDeploy(run.control, naming.bootDiagBucket, run.mode, rotations, machinesOf, (message) =>
    console.info(message),
  );
  return { roles: machineRoles(run.appConfig), record, rotation: rotations.counter, keysRotatedAt: rotations.keys?.at };
}

/**
 * What an earlier run of a target every role serves left undone: a machine of a role beside the one the live record names, and the
 * frontend's entry files when they are not the target's. Empty when the run has nothing to do.
 */
export async function leftovers(
  run: RunConfig,
  { roles, record, sha, frontendBucket }: { roles: readonly MachineRole[]; record: LiveRecord; sha: string; frontendBucket?: string },
): Promise<string[]> {
  const { naming, region, zone, projectId } = run;
  const strays = await Promise.all(
    roles.map(async ({ role }) =>
      (await listRoleMachines(run.key, { zone, projectId, naming, role }))
        .filter(({ id }) => id !== record.roles[role]?.machine)
        .map(({ id }) => `machine ${id} of ${role}`),
    ),
  );
  const entries = frontendBucket
    ? await Promise.all(
        entryFileNames.map(async (name) => {
          const [released, published] = await Promise.all([
            publicFrontendFile(frontendBucket, region, `${releaseEntryPrefix(sha)}${name}`),
            publicFrontendFile(frontendBucket, region, name),
          ]);
          return released && !(published && released.equals(published)) ? [`the published ${name}`] : [];
        }),
      )
    : [];
  return [...strays, ...entries].flat();
}

/** The boot diagnostics this run's machines uploaded to the keys the compose step named, one entry per role; no key for a role with none yet. */
export async function bootDiagnosticsOfRun(run: RunConfig, envs: readonly MachineEnv[]): Promise<RunBootDiagnostics[]> {
  const bucket = run.naming.bootDiagBucket;
  return Promise.all(
    envs.map(async ({ service, bootDiagnostics }): Promise<RunBootDiagnostics> => {
      const key = bootDiagnostics.slice(bootDiagnosticsPrefix.length);
      const body = await readBootDiagnostics(run.s3, bucket, key).catch(() => undefined);
      return body === undefined ? { service } : { service, key, failed: bootFailed(body) };
    }),
  );
}

/** Write a run's record and log to the environment's diagnostics bucket with the deploy key, which may write objects there. */
export async function writeRunRecord(run: RunConfig, record: RunRecord, log: string): Promise<void> {
  const bucket = run.naming.bootDiagBucket;
  await putRunRecord(run.s3, bucket, record);
  await run.s3.send(new PutObjectCommand({ Bucket: bucket, Key: runLogKey(record.run), Body: log, ContentType: 'text/plain; charset=utf-8' }));
}
