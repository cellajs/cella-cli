// review status:unreviewed

import type { S3Client } from '@aws-sdk/client-s3';
import type { EngineConfig, ProxyHeaders } from '../description/schema';
import { deriveInfra } from '../naming';
import { makeS3Client, projectAccessKey } from '../scaleway/s3-client';
import { makeControlClient, type S3Like } from '../stack/control-store';
import { type Environment, isEnvironment } from '../stack/environment';

/** What every step of a deploy works from, loaded once per run: the app's config for the run's mode, its names, and the deploy key. */
export type RunConfig = ReturnType<typeof deriveInfra> & {
  appConfig: EngineConfig;
  mode: Environment;
  /** The headers the app's proxy passes on, which each role's static env names. */
  proxyHeaders: ProxyHeaders | undefined;
  projectId: string;
  /** The deploy key, its access key naming the environment's project to Object Storage. */
  key: { accessKey: string; secretKey: string };
  /** The deploy key's client on the environment's buckets. */
  s3: S3Client;
  /** The same key's client on the control records: the lease, the live record and the rotations. */
  control: S3Like;
};

/** @throws naming the variable when it is not set */
function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`a deploy needs ${name}`);
  return value;
}

/**
 * Load the app's config for the run's mode, with the deploy key in `SCW_ACCESS_KEY` and `SCW_SECRET_KEY` and its project in
 * `SCW_DEFAULT_PROJECT_ID`. Sets `APP_MODE` before the config loads, as the config reads it at its import.
 * @throws for a mode other than production or staging, a config loaded for another mode, or a variable that is not set
 */
export async function loadRunConfig(mode: string): Promise<RunConfig> {
  if (!isEnvironment(mode)) throw new Error(`a deploy goes to production or staging, not '${mode}'`);
  process.env.APP_MODE = mode;
  const { engineConfig: appConfig, proxyHeaders } = await import('../description/app');
  if (appConfig.mode !== mode) throw new Error(`Mode mismatch: requested "${mode}" but loaded config is "${appConfig.mode}"`);
  const projectId = requiredEnv('SCW_DEFAULT_PROJECT_ID');
  const key = { accessKey: projectAccessKey(requiredEnv('SCW_ACCESS_KEY'), projectId), secretKey: requiredEnv('SCW_SECRET_KEY') };
  const infra = deriveInfra(appConfig);
  return {
    ...infra,
    appConfig,
    mode,
    proxyHeaders,
    projectId,
    key,
    s3: await makeS3Client(infra.region, key.accessKey, key.secretKey),
    control: await makeControlClient(infra.region, key.accessKey, key.secretKey),
  };
}
