// review status:unreviewed

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type ExecOptions, type ExecResult, execCommand, mustExec } from '../agent/src/exec';
import { appComposeFile } from '../compose/compose';
import { renderCompose } from '../compose/synth';
import { composeMachineEnvs, machineEnvEntries } from '../lib/deploy/machine-env';
import { composeWaitTimeoutSeconds } from '../lib/deploy/machine-user-data';
import { mainJobExit } from '../lib/deploy/main-job';
import { RunRecorder, runId } from '../lib/deploy/run-record';
import { staticEnv, supplierContext } from '../lib/deploy/static-env';
import { generalConfig } from '../lib/description';
import { engineConfig, pathPrefixes, proxyHeaders } from '../lib/description/app';
import type { EngineConfig } from '../lib/description/schema';
import { proxyEnvSuppliers } from '../lib/env-suppliers';
import { resolvePerMode } from '../lib/general-config';
import { type MachineRole, machineRoles, roleOf, startServicesOf } from '../lib/machine-roles';
import { deriveInfra } from '../lib/naming';
import { runtimeSecrets } from '../lib/runtime-secrets';
import { uploadsKeySecrets } from '../lib/runtime-secrets-config';
import { appLogins } from '../lib/scaleway/db-privileges';
import { serviceEndpoints } from '../lib/services';
import type { Environment } from '../lib/stack/environment';
import { ExitCodeError, errorMessage } from '../lib/utils/errors';
import { engineAssetsDir, repoRoot } from '../lib/utils/paths';
import { buildDeployEnv, type DeployEnv } from '../tasks/deploy-env';
import { ensureSecrets } from '../tasks/ensure-secrets';
import { type FrontendBucketKey, publishEntryFiles, uploadFrontendAssets } from '../tasks/frontend-assets';
import { buildRelease, removeOldImages, run } from './build';
import { dbService, type HostImages, hostCompose, ingressService } from './compose';
import { databaseSetupSql, databaseValues, dbTlsScript, postgresImage, sqlLiteralSafe } from './database';
import { ingressCaddyfile, ingressRoutes } from './ingress';
import { type HostPaths, hostPaths, withHostLock, writeRunRecord } from './state';
import { appendValues, ensureHostPasswords, hostValueNames, loginPasswordName, readValues, valuesBySecretName, valuesSecretClient } from './values';

/** The images the host adds beside the app; the Caddy one is the frontend proxy's base, so a Caddy bump has one place. */
export function hostImages(): HostImages {
  const dockerfile = join(engineAssetsDir, 'caddy', 'Dockerfile');
  const caddy = /^FROM\s+(\S+)/m.exec(readFileSync(dockerfile, 'utf8'))?.[1];
  if (!caddy) throw new Error(`${dockerfile} names no FROM image`);
  return { postgres: postgresImage, caddy };
}

/** The distinct host names of the app's public services, which the ingress serves and gets certificates for. */
export function ingressHosts(config: EngineConfig): string[] {
  return [...new Set(serviceEndpoints(config).map((endpoint) => endpoint.host))];
}

/** The host's Compose file of the app's config. */
export function renderedCompose(): string {
  const file = hostCompose(appComposeFile, machineRoles(engineConfig), hostImages(), ingressHosts(engineConfig));
  return renderCompose(file, 'cella infra host compose');
}

/** The ingress's Caddyfile of the app's config. */
export function renderedCaddyfile(): string {
  return ingressCaddyfile(ingressHosts(engineConfig), ingressRoutes(machineRoles(engineConfig), pathPrefixes));
}

/** Run Compose on the host's project: for a role with its static env, for the database and the ingress with none. */
type Compose = (role: MachineRole | undefined, args: string[], opts?: ExecOptions) => Promise<ExecResult>;

/** Where the frontend's files go, with the key that writes there. */
interface FrontendBucket {
  bucket: string;
  region: string;
  key: FrontendBucketKey;
}
type DatabaseSetup = Parameters<typeof databaseSetupSql>[0];

/**
 * `up` that returns once the services pass their health checks, within the limit a machine's boot gives its own. Without the limit a
 * service that restarts over and over is never unhealthy, and the wait never ends.
 */
const upAndWait = (...words: string[]): string[] => ['up', '-d', '--wait', '--wait-timeout', String(composeWaitTimeoutSeconds), ...words];

/** Run one step: print its title, then how it ended with its seconds, and keep that end in the run's record. */
async function recordedStep<T>(recorder: RunRecorder, title: string, work: () => Promise<T>): Promise<T> {
  console.info(`[host deploy] ${title}`);
  const startedAt = Date.now();
  const end = (outcome: 'ok' | 'error') => {
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    recorder.step(title, seconds, outcome);
    console.info(`[host deploy] ${title}: ${outcome === 'ok' ? 'ok' : 'failed'} (${seconds}s)`);
  };
  try {
    const value = await work();
    end('ok');
    return value;
  } catch (error) {
    end('error');
    throw error;
  }
}

/** Write a file only its owner reads. `writeFileSync` sets the mode of a file it creates alone. */
function writePrivate(path: string, text: string): void {
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/** @throws when `values` holds nothing under `name` */
function requiredValue(values: ReadonlyMap<string, string>, name: string): string {
  const value = values.get(name);
  if (!value) throw new Error(`host values: ${name} has no value`);
  return value;
}

/** @throws when the checkout holds a changed or an untracked file, which the images would carry and the commit does not */
async function refuseUncommitted(): Promise<void> {
  const changed = (await mustExec(execCommand, 'git', ['status', '--porcelain'], { cwd: repoRoot })).stdout.trimEnd();
  if (changed) throw new Error(`the checkout has changes its commit does not, which the images would carry:\n${changed}`);
}

/** The host's values with every one the engine makes; what it made is appended to the values file. */
async function ensureValues(paths: HostPaths): Promise<Map<string, string>> {
  // The operator's secrets are in the file, under whatever mode it was made with.
  if (existsSync(paths.values)) chmodSync(paths.values, 0o600);
  const values = readValues(paths.values);
  const passwords = ensureHostPasswords(
    values,
    appLogins().map(({ name }) => name),
  );
  const client = valuesSecretClient(values, runtimeSecrets);
  // The database's connection strings come from its container, a later step.
  await ensureSecrets({ client, secrets: runtimeSecrets.filter((definition) => !definition.database) });
  appendValues(paths.values, new Map([...passwords, ...client.written()]));
  return values;
}

/** Write the Compose file, its `.env`, each role's static env, the database's env and the Caddyfile. */
function writeHostFiles(paths: HostPaths, sha: string, values: ReadonlyMap<string, string>, roles: readonly MachineRole[]): void {
  const { naming } = deriveInfra(engineConfig);
  writePrivate(paths.compose, renderedCompose());
  writeFileSync(paths.composeEnv, `COMPOSE_PROJECT_NAME=${naming.slug}\nCOMPOSE_PROFILES=*\n`);
  // A service with a container of its own is reached by its Compose service; one its role's process carries, by the role's.
  const containers = new Set(roles.flatMap((role) => startServicesOf(role)));
  for (const role of roles) {
    const env = staticEnv({
      role,
      registry: `localhost/${naming.registryNamespace}`,
      release: sha,
      internalAddress: (service, port) => ({ host: containers.has(service) ? service : (roleOf(engineConfig, service) ?? service), port }),
      suppliers: proxyEnvSuppliers(proxyHeaders),
      context: supplierContext(engineConfig),
    });
    writeFileSync(paths.roleEnv(role.role), `${env}\n`);
  }
  const superuser = sqlLiteralSafe('superuser password', requiredValue(values, hostValueNames.superuserPassword));
  writePrivate(paths.dbEnv, `POSTGRES_PASSWORD=${superuser}\n`);
  mkdirSync(dirname(paths.caddyfile), { recursive: true });
  writeFileSync(paths.caddyfile, renderedCaddyfile());
}

/**
 * Make the database's certificate when absent, start the database, and create its roles and database when absent.
 * @returns the certificate's PEM text
 */
async function startDatabase(compose: Compose, setup: DatabaseSetup): Promise<string> {
  const tlsRun = ['run', '--rm', '--no-deps', '-T', '--user', 'root', '--entrypoint', 'sh', dbService, '-c', dbTlsScript];
  // Its stdout is the certificate, which the log leaves out.
  const tls = await compose(undefined, tlsRun, { onLine: (line, stream) => stream === 'stderr' && console.error(line) });
  await compose(undefined, upAndWait(dbService));
  const psql = ['exec', '-T', dbService, 'psql', '-v', 'ON_ERROR_STOP=1', '-q', '-U', 'postgres', '-d', 'postgres'];
  await compose(undefined, psql, { input: databaseSetupSql(setup) });
  return tls.stdout;
}

/**
 * Write each role's env file of runtime values.
 * @returns where the frontend's files go; undefined for an app without a frontend bucket
 * @throws an ExitCodeError of `mainJobExit.blocked` when a required value, or the uploads key the frontend upload takes, is not set
 */
function writeRuntimeEnvs(
  paths: HostPaths,
  values: ReadonlyMap<string, string>,
  database: DatabaseSetup & { certificate: string },
  env: DeployEnv,
): FrontendBucket | undefined {
  const machines = machineEnvEntries(engineConfig);
  const entries = machines.flatMap((machine) => machine.entries);
  const supplied = new Map([...valuesBySecretName(values, entries), ...databaseValues(runtimeSecrets, database)]);
  const { files, owed } = composeMachineEnvs(machines, supplied);
  const [accessKey = '', secretKey = ''] = uploadsKeySecrets.map(({ envVar }) => values.get(envVar) ?? '');
  if (env.frontend_bucket && (!accessKey || !secretKey)) {
    owed.push(`the frontend upload takes the uploads key: ${uploadsKeySecrets.map(({ envVar }) => envVar).join(', ')}`);
  }
  if (owed.length > 0) {
    throw new ExitCodeError(`Blocked: ${owed.join('; ')}. Write each value into ${paths.values} and run the deploy again.`, mainJobExit.blocked);
  }
  for (const [role, text] of Object.entries(files)) writePrivate(paths.roleRuntimeEnv(role), text);
  return env.frontend_bucket ? { bucket: env.frontend_bucket, region: env.region, key: { accessKey, secretKey } } : undefined;
}

/**
 * Deploy the commit the checkout is on to this host, each step in the run's record. A step from the roles' start on that fails leaves the
 * host as far as it got: the record says `failed`, and the next target or a raised retry counter deploys again.
 * @throws when the checkout has uncommitted changes, another deploy holds the host or a step fails; an ExitCodeError of
 * `mainJobExit.blocked` when a value is owed
 */
export async function hostDeploy({ mode, retry }: { mode: Environment; retry: number }): Promise<void> {
  const { naming } = deriveInfra(engineConfig);
  const roles = machineRoles(engineConfig);
  const env = buildDeployEnv(engineConfig);
  const paths = hostPaths(naming.slug);
  const sha = (await mustExec(execCommand, 'git', ['rev-parse', 'HEAD'], { cwd: repoRoot })).stdout.trim();
  const recorder = new RunRecorder({ run: runId(sha), environment: mode, target: sha, retry });
  // Under the lock the record is written after every step: a deploy that is killed still shows how far it came.
  let locked = false;
  const step = async <T>(title: string, work: () => Promise<T>): Promise<T> => {
    try {
      return await recordedStep(recorder, title, work);
    } finally {
      if (locked) writeRunRecord(paths, recorder.record());
    }
  };
  const project = ['compose', '-p', naming.slug, '--project-directory', paths.dir, '-f', paths.compose];
  // Compose reads every service block whatever it starts: a call takes each role's static env, and the starting role's last, which wins.
  const envFiles = (role?: MachineRole) => [
    paths.composeEnv,
    ...roles.filter((other) => other !== role).map((other) => paths.roleEnv(other.role)),
    ...(role ? [paths.roleEnv(role.role)] : []),
  ];
  const compose: Compose = (role, args, opts) =>
    run('docker', [...project, ...envFiles(role).flatMap((file) => ['--env-file', file]), ...args], opts);

  console.info(`[host deploy] run ${recorder.record().run}: ${sha} to ${mode} (retry ${retry})`);
  await step('Commit', refuseUncommitted);
  await withHostLock(paths, async () => {
    locked = true;
    writeRunRecord(paths, recorder.record());
    try {
      const values = await step('Values', () => ensureValues(paths));
      await step('Files', async () => writeHostFiles(paths, sha, values, roles));
      const setup: DatabaseSetup = {
        database: naming.dbName,
        runtimePassword: requiredValue(values, hostValueNames.runtimePassword),
        adminPassword: requiredValue(values, hostValueNames.adminPassword),
        yjsPassword: requiredValue(values, hostValueNames.yjsPassword),
        logins: appLogins().map(({ name, level }) => ({ name, level, password: requiredValue(values, loginPasswordName(name)) })),
      };
      const certificate = await step('Database', () => startDatabase(compose, setup));
      const frontend = await step('Env files', async () => writeRuntimeEnvs(paths, values, { ...setup, certificate }, env));
      const build = { mode, sha, slug: naming.slug, namespace: naming.registryNamespace, env, paths, frontend: frontend !== undefined };
      await step('Build', () => buildRelease(build));
      if (frontend) {
        // The bucket's answer alone, such as `Forbidden`, names neither the bucket nor the key.
        await step('Upload', () =>
          uploadFrontendAssets({ distDir: paths.frontend, sha, ...frontend }).catch((error: unknown) => {
            const key = uploadsKeySecrets.map(({ envVar }) => envVar).join(' and ');
            throw new Error(`the upload to ${frontend.bucket} with ${key} failed`, { cause: error });
          }),
        );
      }
      // The primary role is first: its release companion migrates the database before another role runs the release.
      await step('Start', async () => {
        for (const role of roles) await compose(role, upAndWait(...startServicesOf(role)));
      });
      // Made anew by every deploy: Caddy reads its Caddyfile at its start alone.
      await step('Ingress', () => compose(undefined, upAndWait('--remove-orphans', '--force-recreate', ingressService)));
      if (frontend) {
        const retentionDays = resolvePerMode(generalConfig.assets.retentionDays, mode);
        await step('Publish', () => publishEntryFiles({ distDir: paths.frontend, sha, retentionDays, ...frontend }));
      }
      await step('Smoke', async () =>
        (await import('../tasks/smoke')).main({
          sha,
          services: env.enabled_services,
          ...(env.primary_role ? { primary: env.primary_role } : {}),
          ...(frontend ? { dist: join(paths.frontend, 'index.html') } : {}),
        }),
      );
      await step('Old images', () => removeOldImages(naming.registryNamespace, sha));
      recorder.finish('deployed');
    } catch (error) {
      recorder.finish(error instanceof ExitCodeError && error.exitCode === mainJobExit.blocked ? 'blocked' : 'failed', errorMessage(error));
      throw error;
    } finally {
      writeRunRecord(paths, recorder.record());
    }
  });
}
