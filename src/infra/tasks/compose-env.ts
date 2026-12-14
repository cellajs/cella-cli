// review status:unreviewed

import { bootAccountsPrefix } from '../lib/deploy/boot-accounts';
import { composeMachineEnvs, machineEnvEntries } from '../lib/deploy/machine-env';
import { mainJobExit } from '../lib/deploy/main-job';
import { envObjectKey, releaseMachine } from '../lib/deploy/release-archives';
import { runStamp } from '../lib/deploy/run-record';
import { deriveInfra } from '../lib/naming';
import { actionCommand } from '../lib/operator-actions';
import { deployS3Key, makeS3Client, projectAccessKey } from '../lib/scaleway/s3-client';
import { createSecretManagerClient } from '../lib/scaleway/scaleway-secret-manager';
import { runtimeFolder } from '../lib/scaleway/secret-paths';
import { ExitCodeError } from '../lib/utils/errors';

/** One machine's env file of a release: the env object it is written to and the boot account key its machine uploads to. */
export interface MachineEnv {
  service: string;
  /** Key of the env object in the boot-diag bucket, and the version written, which the deploy deletes once the machine booted. */
  env: string;
  envVersion?: string;
  bootAccount: string;
}

/** The blocked end that names every value owed and what stores each kind. */
export function blocked(owed: string[]): ExitCodeError {
  return new ExitCodeError(
    `Blocked: ${owed.join('; ')}. Store an operator value with \`${actionCommand('env')}\`, which starts this target again; a generated or database value is made by \`${actionCommand('apply')}\`, the uploads and bucket keys by \`${actionCommand('identities')}\`.`,
    mainJobExit.blocked,
  );
}

/** A boot account's key, the time it is named at in the form the readers sort by (lib/deploy/boot-accounts.ts). */
function bootAccountKey(service: string, now: Date): string {
  return `${bootAccountsPrefix}${service}-${runStamp(now)}-boot.log`;
}

/**
 * The deploy's step before the build: read the runtime values with the deploy key and compose each machine role's env file in memory,
 * none written.
 * @returns each role's env file text, by role
 * @throws an ExitCodeError of `mainJobExit.blocked` naming every value owed: a required one not set, one that is not one line or holds `'`
 */
export async function composeEnv({ projectId }: { projectId: string }): Promise<Record<string, string>> {
  const { secretKey } = deployS3Key();
  if (!projectId || !secretKey) throw new Error('Required: SCW_SECRET_KEY and the project id');
  const { engineConfig: appConfig } = await import('../lib/description/app');
  const { region } = deriveInfra(appConfig);
  const machines = machineEnvEntries(appConfig);

  const secrets = createSecretManagerClient({ secretKey, region, projectId });
  const listed = await secrets.listSecretsUnder(runtimeFolder);
  const needed = new Set(machines.flatMap((machine) => machine.entries.map((entry) => entry.secretName)));
  const values = new Map<string, string>();
  for (const container of listed.filter((secret) => needed.has(secret.name) && (secret.version_count ?? 0) > 0)) {
    values.set(container.name, await secrets.accessLatestValue(container.id));
  }
  const { files, owed } = composeMachineEnvs(machines, values);
  if (owed.length > 0) throw blocked(owed);
  console.info('[compose-env] every required runtime value is stored');
  return files;
}

/** What the deploy hands the write of its env files: the release and each role's env file text. */
export interface WriteEnvStep {
  projectId: string;
  sha: string;
  files: Readonly<Record<string, string>>;
}

/**
 * The deploy's step once the release is built and its description checked: write each role's env file to the boot-diag bucket under
 * `env/`, where only the deploy key reads it.
 * @returns each env object with the boot account key its machine uploads to, from which the deploy hands each new machine its links
 */
export async function writeEnvFiles({ projectId, sha, files }: WriteEnvStep): Promise<MachineEnv[]> {
  const { accessKey, secretKey } = deployS3Key();
  if (!projectId || !secretKey) throw new Error('Required: SCW_SECRET_KEY and the project id');
  const { engineConfig: appConfig } = await import('../lib/description/app');
  const { naming, region } = deriveInfra(appConfig);
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const s3 = await makeS3Client(region, projectAccessKey(accessKey, projectId), secretKey);
  const now = new Date();
  const written: MachineEnv[] = [];
  for (const [service, text] of Object.entries(files)) {
    const key = envObjectKey(releaseMachine(service, sha));
    const put = await s3.send(new PutObjectCommand({ Bucket: naming.bootDiagBucket, Key: key, Body: text, ContentType: 'text/plain' }));
    written.push({ service, env: key, ...(put.VersionId ? { envVersion: put.VersionId } : {}), bootAccount: bootAccountKey(service, now) });
    console.info(`[compose-env] ${service}: ${key}`);
  }
  return written;
}
