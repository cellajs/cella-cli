// review:unreviewed

import { dbExposureConfigured } from '../db-public-endpoint';
import { readAppliedEngine } from '../deploy/applied-engine';
import { readLiveRecord } from '../deploy/live-record';
import { findMainJob } from '../deploy/main-job';
import type { EngineConfig } from '../description/schema';
import { deriveInfra } from '../naming';
import { type KeyPair, resolveOperatorIdentity } from '../scaleway/operator-identity';
import { projectAccessKey } from '../scaleway/s3-client';
import { listJobRuns, readJobDefinition } from '../scaleway/serverless-jobs';
import { leaseLive, lockKey, makeControlClient, peekLock, stateBucket } from '../stack/control-store';
import type { StackContext } from '../stack/stack-context';
import type { ProbeSession, ScalewayFacts } from './types';

/** An S3-style NoSuchBucket, distinct from a refused read (bucket exists). */
function isNoSuchBucket(err: unknown): boolean {
  const e = err as { name?: string };
  return e?.name === 'NoSuchBucket';
}

/** The main job's definition and its newest runs; null before an apply makes it. */
async function readMainJob(appConfig: EngineConfig, projectId: string, auth: { secretKey: string }): Promise<ScalewayFacts['mainJob']> {
  const { region } = deriveInfra(appConfig);
  const definitionId = await findMainJob({ appConfig, projectId }, auth);
  if (!definitionId) return null;
  const [definition, runs] = await Promise.all([
    readJobDefinition(auth, { region, definitionId }),
    listJobRuns(auth, { region, projectId, definitionId }),
  ]);
  return { definitionId, definition, runs };
}

/** The facts the providers share, read in parallel: a read that fails leaves its field undefined, which its checks report as unknown. */
async function readScalewayFacts(appConfig: EngineConfig, mode: string, projectId: string, key: KeyPair): Promise<ScalewayFacts> {
  // The buckets are in the environment's project, which a key made in another one names as `<access key>@<project id>`.
  const s3 = makeControlClient(appConfig.s3.region, projectId ? projectAccessKey(key.accessKey, projectId) : key.accessKey, key.secretKey);
  const control = s3.then((client) => ({ client, bucket: deriveInfra(appConfig).naming.bootDiagBucket }));
  const [stateBucketExists, lock, live, applied, mainJob] = await Promise.all([
    s3
      .then(async (client) => {
        const { ListObjectsV2Command } = await import('@aws-sdk/client-s3');
        await client.send(new ListObjectsV2Command({ Bucket: stateBucket(appConfig.slug), MaxKeys: 1 }));
        return true;
      })
      .catch((err: unknown) => (isNoSuchBucket(err) ? false : undefined)),
    control
      .then(({ client, bucket }) => peekLock(client, bucket, lockKey(mode)))
      .then((info) =>
        info
          ? {
              held: true,
              owner: info.owner,
              operation: info.operation,
              acquiredAt: info.acquiredAt,
              expiresAt: info.expiresAt,
              stale: !leaseLive(info),
            }
          : { held: false },
      )
      .catch(() => undefined),
    control
      .then(({ client, bucket }) => readLiveRecord(client, bucket, mode))
      .then(({ record }) => record)
      .catch(() => undefined),
    control
      .then(({ client, bucket }) => readAppliedEngine(client, bucket, mode))
      .then((engine) => engine ?? null)
      .catch(() => undefined),
    projectId ? readMainJob(appConfig, projectId, { secretKey: key.secretKey }).catch(() => undefined) : undefined,
  ]);
  return { stateBucketExists, lock, live, applied, mainJob };
}

/**
 * Build the probe session the providers draw on: the stack context, the key to probe with (the observer key, else the key the process
 * was started with), the operator key when the run holds it, and one memoized best-effort read of the state bucket's presence, the control
 * records (the lease, the live record, the rotations) and the main job's definition with its newest runs, shared by the providers.
 */
export function buildSession(
  context: Pick<StackContext, 'environment' | 'appConfig' | 'state' | 'projectId'>,
  operatorKey: KeyPair | undefined,
): ProbeSession {
  const identity = resolveOperatorIdentity();
  const aws =
    process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
      ? { accessKey: process.env.AWS_ACCESS_KEY_ID, secretKey: process.env.AWS_SECRET_ACCESS_KEY }
      : undefined;
  const key = identity.observer ?? identity.ambient ?? aws;
  const { environment: mode, appConfig, projectId } = context;
  let memo: Promise<ScalewayFacts> | undefined;
  return {
    mode,
    appConfig,
    stackState: context.state,
    projectId,
    key,
    operatorKey,
    dbExposureConfigured: dbExposureConfigured(mode),
    scalewayFacts() {
      memo ??= key ? readScalewayFacts(appConfig, mode, projectId, key) : Promise.resolve({});
      return memo;
    },
  };
}
