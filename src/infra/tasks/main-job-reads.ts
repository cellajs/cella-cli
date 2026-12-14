// review status:unreviewed

import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readEnvironmentsFile } from '../lib/deploy/environments-file';
import { defaultBranchContains, listRemoteRefs } from '../lib/deploy/git-remote';
import { readRepositoryKey, repositoryReadError, repositoryUrl } from '../lib/deploy/repository-key';
import { bucketRunStore, commitRecords, putRunRecord } from '../lib/deploy/run-store';
import type { ScheduledEffects } from '../lib/deploy/scheduled-run';
import type { RemoteRef } from '../lib/deploy/target';
import { deriveInfra } from '../lib/naming';
import { makeS3Client, projectAccessKey } from '../lib/scaleway/s3-client';
import { createSecretManagerClient } from '../lib/scaleway/scaleway-secret-manager';
import { acquireLock, handOverLock, lockKey, makeControlClient, releaseLock } from '../lib/stack/control-store';

/** What a main job run reads with: its environment, the deploy key and the key's project. */
export interface MainJobScope {
  mode: string;
  key: { accessKey: string; secretKey: string };
  projectId: string;
}

/** The app's config for the run's mode, loaded once `APP_MODE` names it. */
async function appConfigOf(mode: string) {
  process.env.APP_MODE = mode;
  return (await import('../lib/description/app')).engineConfig;
}

/** A repository read that failed, as the refusal that names the read key a private repository needs. */
const refusedRead =
  (mode: string, readKey: string | undefined) =>
  (error: unknown): never => {
    throw repositoryReadError(mode, readKey, error);
  };

/** The repository read key a private repository needs, from the environment's Secret Manager. */
async function repositoryReadKey({ mode, key, projectId }: MainJobScope): Promise<string | undefined> {
  const { region } = deriveInfra(await appConfigOf(mode));
  return readRepositoryKey(createSecretManagerClient({ secretKey: key.secretKey, region, projectId }));
}

/** The repository's release tags as `git ls-remote` lists them, with the repository read key a private repository needs. */
export async function releaseRefs(scope: MainJobScope): Promise<RemoteRef[]> {
  const readKey = await repositoryReadKey(scope);
  return listRemoteRefs(repositoryUrl(), readKey)(['refs/tags/*']).catch(refusedRead(scope.mode, readKey));
}

/** Whether the repository's default branch contains the commit, read with the same read key. */
export async function onDefaultBranch(scope: MainJobScope, sha: string): Promise<boolean> {
  const readKey = await repositoryReadKey(scope);
  const dir = await mkdtemp(join(tmpdir(), 'default-branch-'));
  return defaultBranchContains({ repository: repositoryUrl(), key: readKey, dir, sha }).catch(refusedRead(scope.mode, readKey));
}

/** The lease, the reads and the record write of a scheduled run, on the deploy key. */
export async function scheduledEffects(scope: MainJobScope): Promise<ScheduledEffects> {
  const { mode, key, projectId } = scope;
  const { naming, region } = deriveInfra(await appConfigOf(mode));
  const bucket = naming.bootDiagBucket;
  const bucketKey = projectAccessKey(key.accessKey, projectId);
  const control = await makeControlClient(region, bucketKey, key.secretKey);
  const s3 = await makeS3Client(region, bucketKey, key.secretKey);
  const repository = repositoryUrl();
  // Read once the lease is held, as every read after it.
  let readKey: Promise<string | undefined> | undefined;
  const repositoryKey = () => {
    readKey ??= readRepositoryKey(createSecretManagerClient({ secretKey: key.secretKey, region, projectId }));
    return readKey;
  };
  // The deploy renews the lease from the moment it takes it over; this covers the look and the deploy's start.
  const ttlMs = 5 * 60_000;
  return {
    takeLease: async (owner, operation) => {
      const result = await acquireLock(control, bucket, lockKey(mode), { owner, operation, ttlMs });
      return result.acquired ? undefined : result.held;
    },
    handOverLease: (from, to, operation) => handOverLock(control, bucket, lockKey(mode), { from, to, operation, ttlMs }),
    releaseLease: (owner) => releaseLock(control, bucket, lockKey(mode), { owner }),
    environmentsFile: async () => {
      const readKey = await repositoryKey();
      const dir = await mkdtemp(join(tmpdir(), 'environments-'));
      return readEnvironmentsFile({ repository, key: readKey, dir }).catch(refusedRead(mode, readKey));
    },
    listRemote: async (patterns) => {
      const readKey = await repositoryKey();
      return listRemoteRefs(repository, readKey)(patterns).catch(refusedRead(mode, readKey));
    },
    records: (sha) => commitRecords(bucketRunStore(s3, bucket), sha),
    writeRecord: (record) => putRunRecord(s3, bucket, record),
  };
}
