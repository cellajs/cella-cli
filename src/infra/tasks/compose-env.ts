import { writeFile } from 'node:fs/promises';
import { bootAccountsPrefix } from '../lib/deploy/boot-accounts';
import { composeMachineEnvs, machineEnvEntries } from '../lib/deploy/machine-env';
import { mainJobExit } from '../lib/deploy/main-job';
import { envObjectKey, releaseMachine } from '../lib/deploy/release-archives';
import { runStamp } from '../lib/deploy/run-record';
import { deriveInfra } from '../lib/naming';
import { actionCommand } from '../lib/operator-actions';
import type { RuntimeEnvEntry } from '../lib/runtime-secrets';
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

/**
 * The required names no container of the runtime folder holds a version of, from the folder's listing alone: the deploy's check before the
 * build, which reads no value. A version whose value is empty, spans lines or holds `'` still ends the run blocked at the composition.
 */
export function requiredWithoutValue(
  machines: ReadonlyArray<{ entries: readonly RuntimeEnvEntry[] }>,
  listed: ReadonlyArray<{ name: string; version_count?: number }>,
): RuntimeEnvEntry[] {
  const stored = new Set(listed.filter((secret) => (secret.version_count ?? 0) > 0).map((secret) => secret.name));
  const missing = new Map<string, RuntimeEnvEntry>();
  for (const { entries } of machines) {
    for (const entry of entries) if (entry.required && !stored.has(entry.secretName)) missing.set(`${entry.envVar} [${entry.secretName}]`, entry);
  }
  return [...missing.values()];
}

/** A boot account's key, the time it is named at in the form the readers sort by (lib/deploy/boot-accounts.ts). */
function bootAccountKey(service: string, now: Date): string {
  return `${bootAccountsPrefix}${service}-${runStamp(now)}-boot.log`;
}

/** What the deploy hands its env steps: the check before the build, then the release and the file the env objects go to. */
export type ComposeEnvStep = { projectId: string } & ({ check: true } | { check?: false; sha: string; out: string });

/**
 * The deploy's two steps around the build. With `check`, before it: refuse a required value the runtime folder holds no version of,
 * reading none. Without, once the release is built and its description checked: read the runtime values with the deploy key, compose each
 * machine's env file and write it to the boot-diag bucket under `env/`, where only the deploy key reads it, and the env objects and boot
 * account keys to `out`, from which the deploy hands each new machine its links.
 */
export async function main(step: ComposeEnvStep): Promise<void> {
  const { projectId } = step;
  const { accessKey, secretKey } = deployS3Key();
  if (!projectId || !secretKey) throw new Error('Required: SCW_SECRET_KEY and the project id');
  const { engineConfig: appConfig } = await import('../lib/description/app');
  const { naming, region } = deriveInfra(appConfig);
  const machines = machineEnvEntries(appConfig);

  const secrets = createSecretManagerClient({ secretKey, region, projectId });
  const listed = await secrets.listSecretsUnder(runtimeFolder);
  if (step.check) {
    const missing = requiredWithoutValue(machines, listed).map((entry) => `${entry.envVar} [${entry.secretName}]`);
    if (missing.length > 0) throw blocked([`required runtime values are not set: ${missing.join(', ')}`]);
    console.info('[compose-env] every required runtime value is stored');
    return;
  }
  const { sha, out } = step;
  const needed = new Set(machines.flatMap((machine) => machine.entries.map((entry) => entry.secretName)));
  const values = new Map<string, string>();
  for (const container of listed.filter((secret) => needed.has(secret.name) && (secret.version_count ?? 0) > 0)) {
    values.set(container.name, await secrets.accessLatestValue(container.id));
  }
  const { files, owed } = composeMachineEnvs(machines, values);
  if (owed.length > 0) throw blocked(owed);

  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const s3 = await makeS3Client(region, projectAccessKey(accessKey, projectId), secretKey);
  const now = new Date();
  const written: MachineEnv[] = [];
  for (const { service } of machines) {
    const key = envObjectKey(releaseMachine(service, sha));
    const put = await s3.send(
      new PutObjectCommand({ Bucket: naming.bootDiagBucket, Key: key, Body: files[service] ?? '', ContentType: 'text/plain' }),
    );
    written.push({ service, env: key, ...(put.VersionId ? { envVersion: put.VersionId } : {}), bootAccount: bootAccountKey(service, now) });
    console.info(`[compose-env] ${service}: ${key}`);
  }
  await writeFile(out, JSON.stringify(written, null, 2), { mode: 0o600 });
}
