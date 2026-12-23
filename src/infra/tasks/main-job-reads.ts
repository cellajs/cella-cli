// review:unreviewed

import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readEnvironmentsFile } from '../lib/deploy/environments-file';
import { defaultBranchContains, listRemoteRefs, packageJsonAt } from '../lib/deploy/git-remote';
import { readRepositoryKey, repositoryReadError, repositoryUrl } from '../lib/deploy/repository-key';
import { bucketRunStore, commitRecords, putRunRecord } from '../lib/deploy/run-store';
import type { ScheduledEffects } from '../lib/deploy/scheduled-run';
import type { RemoteRef } from '../lib/deploy/target';
import { deriveInfra } from '../lib/naming';
import { makeS3Client, projectAccessKey } from '../lib/scaleway/s3-client';
import { createSecretManagerClient } from '../lib/scaleway/scaleway-secret-manager';
import { acquireLock, lockKey, makeControlClient, releaseLock } from '../lib/stack/control-store';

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

/** A repository read that failed, as the rejection that names the read key a private repository needs. */
const rejectedRead =
  (mode: string, readKey: string | undefined) =>
  (error: unknown): never => {
    throw repositoryReadError(mode, readKey, error);
  };

/** A run's reads of the repository, each with the read key a private repository needs. */
export interface RepositoryReads {
  /** The release tags as `git ls-remote` lists them. */
  releaseRefs(): Promise<RemoteRef[]>;
  /** Whether the default branch contains the commit. */
  onDefaultBranch(sha: string): Promise<boolean>;
  /** The root `package.json` at a commit the default branch contains; '' without one. */
  packageJson(sha: string): Promise<string>;
  /** The environments file at the head of the default branch. */
  environmentsFile(): Promise<string>;
  listRemote(patterns: string[]): Promise<RemoteRef[]>;
}

/** The repository a run reads. Its read key is read from the environment's Secret Manager at the first read, once a run. */
export function repositoryReads({ mode, key, projectId }: MainJobScope): RepositoryReads {
  const repository = repositoryUrl();
  let keyRead: Promise<string | undefined> | undefined;
  const withKey = async <T>(read: (readKey: string | undefined) => Promise<T>): Promise<T> => {
    keyRead ??= appConfigOf(mode).then((config) =>
      readRepositoryKey(createSecretManagerClient(key, { region: deriveInfra(config).region, projectId })),
    );
    const readKey = await keyRead;
    return read(readKey).catch(rejectedRead(mode, readKey));
  };
  const tempDir = (prefix: string) => mkdtemp(join(tmpdir(), prefix));
  return {
    releaseRefs: () => withKey((readKey) => listRemoteRefs(repository, readKey)(['refs/tags/*'])),
    onDefaultBranch: async (sha) => {
      const dir = await tempDir('default-branch-');
      return withKey((readKey) => defaultBranchContains({ repository, key: readKey, dir, sha }));
    },
    packageJson: async (sha) => {
      const dir = await tempDir('release-version-');
      return withKey((readKey) => packageJsonAt({ repository, key: readKey, dir, sha }));
    },
    environmentsFile: async () => {
      const dir = await tempDir('environments-');
      return withKey((readKey) => readEnvironmentsFile({ repository, key: readKey, dir }));
    },
    listRemote: (patterns) => withKey((readKey) => listRemoteRefs(repository, readKey)(patterns)),
  };
}

/** The lease, the reads and the record write of a scheduled run, on the deploy key and the run's repository reads. */
export async function scheduledEffects(scope: MainJobScope, repository: RepositoryReads): Promise<ScheduledEffects> {
  const { mode, key, projectId } = scope;
  const { naming, region } = deriveInfra(await appConfigOf(mode));
  const bucket = naming.bootDiagBucket;
  const bucketKey = projectAccessKey(key.accessKey, projectId);
  const control = await makeControlClient(region, bucketKey, key.secretKey);
  const s3 = await makeS3Client(region, bucketKey, key.secretKey);
  // The deploy renews the lease from the moment it takes it over; this covers the look and the deploy's start.
  const ttlMs = 5 * 60_000;
  return {
    takeLease: async (owner, operation) => {
      const result = await acquireLock(control, bucket, lockKey(mode), { owner, operation, ttlMs });
      return result.acquired ? undefined : result.held;
    },
    releaseLease: (owner) => releaseLock(control, bucket, lockKey(mode), { owner }),
    environmentsFile: repository.environmentsFile,
    listRemote: repository.listRemote,
    records: (sha) => commitRecords(bucketRunStore(s3, bucket), sha),
    writeRecord: (record) => putRunRecord(s3, bucket, record),
  };
}
