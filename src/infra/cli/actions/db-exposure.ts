// review status:unreviewed

import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAclInput } from '../../lib/db-exposure-acl';
import { closePublicEndpoints, endpointAddress, exposureOverlayPath, openPublicEndpoint, publicEndpoints } from '../../lib/db-public-endpoint';
import { deriveInfra } from '../../lib/naming';
import { formatPostgresUrl } from '../../lib/postgres-url';
import { resolveOperatorIdentity } from '../../lib/scaleway/operator-identity';
import { createRdbClient, type RdbEndpoint } from '../../lib/scaleway/scaleway-rdb';
import { createSecretManagerClient } from '../../lib/scaleway/scaleway-secret-manager';
import { engineFolder } from '../../lib/scaleway/secret-paths';
import { pulumiConfigRm, pulumiConfigSet } from '../../lib/stack/pulumi-up';
import { readDatabaseOutputs } from '../../lib/stack/store-outputs';
import { postgresRoleNames } from '../../lib/stores';
import { checkMark, crossMark, pc, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { hardenPublicDsn } from '../../lib/utils/public-dsn';
import { within } from '../../lib/utils/retry';
import { rolePasswordSecretName } from '../../tasks/ensure-database';
import { confirm, input, steps } from '../prompts/back';
import { endAction, endsAction, type InfraContext, pointTo } from '../shared';
import { type OperatorApplyOptions, runOperatorApply } from './operator-apply';
import { acquireOperatorKey } from './operator-unlock';

// Pulumi config keys consumed by resources/stores/postgres-managed.ts and the outputs it exports.
const dbEndpointKey = 'infra:dbPublicEndpoint';
const dbAclKey = 'infra:dbPublicAcl';
// Key within the database store's outputs.
const dbCaOutput = 'caCertificate';

/**
 * Create the exposure overlay by copying the committed stack config, whose `encryptionsalt` its secret config encrypts under.
 * While the returned overlay file exists, the CLI menu treats the endpoint as exposure-managed.
 */
function writeExposureOverlay(stackPath: string, environment: string): string {
  const overlayPath = exposureOverlayPath(environment);
  copyFileSync(stackPath, overlayPath);
  return overlayPath;
}

/** Delete the exposure overlay after a successful close of the endpoint. */
export function removeExposureOverlay(environment: string): void {
  rmSync(exposureOverlayPath(environment), { force: true });
}

/** Detect the operator's current public IPv4 via a well-known echo service: undefined unless its whole body is one IPv4 address. */
export async function detectPublicIp(): Promise<string | undefined> {
  try {
    const res = await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return undefined;
    const body = (await res.text()).trim();
    return isIPv4(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The admin connection string over a public endpoint, empty without a database output or a kept admin password: the admin role's password
 * from the engine folder, which the operator key of the converge reads. No password passes through the state.
 */
export async function readPublicDsn(
  env: NodeJS.ProcessEnv,
  stack: string,
  context: Pick<InfraContext, 'appConfig' | 'environment' | 'projectId'>,
  endpoint: RdbEndpoint,
): Promise<string> {
  const { databaseName } = readDatabaseOutputs(env, stack);
  const host = endpoint.hostname || endpoint.ip;
  if (!host || !endpoint.port || !databaseName) return '';
  const secrets = createSecretManagerClient({ secretKey: convergeSecretKey(env), region: context.appConfig.s3.region, projectId: context.projectId });
  const kept = await secrets.getSecretByName(rolePasswordSecretName('admin'), engineFolder);
  if (!kept) return '';
  return formatPostgresUrl(postgresRoleNames.admin, await secrets.accessLatestValue(kept.id), host, String(endpoint.port), databaseName);
}

/** Read the database instance CA certificate store output (PEM; empty when unavailable). */
export function readDbCa(env: NodeJS.ProcessEnv, stack: string): string {
  return readDatabaseOutputs(env, stack)[dbCaOutput] ?? '';
}

/**
 * Write the instance CA to a 0600 file in a folder this run creates, for `sslrootcert`: the printed break-glass DSN then verifies the
 * server certificate and hostname. A fixed name in the shared temp folder is one another account can create first. The file stays after
 * the CLI exits, since the printed string names it. Undefined when the CA output is unavailable.
 */
function writeDbCaFile(env: NodeJS.ProcessEnv, stack: string): string | undefined {
  const ca = readDbCa(env, stack);
  if (!ca) return undefined;
  const caPath = join(mkdtempSync(join(tmpdir(), 'cella-db-ca-')), 'ca.pem');
  writeFileSync(caPath, `${ca}\n`, { mode: 0o600 });
  return caPath;
}

/** The secret key a converge env authenticates with: the operator key this run holds. */
function convergeSecretKey(env: NodeJS.ProcessEnv): string {
  if (!env.SCW_SECRET_KEY) throw new Error('the converge environment carries no SCW_SECRET_KEY');
  return env.SCW_SECRET_KEY;
}

/** The managed PostgreSQL instance, looked up by its name over the RDB API; `instanceId` is undefined before it exists. */
async function lookupDbInstance(context: InfraContext, secretKey: string) {
  const { naming, region } = deriveInfra(context.appConfig);
  const client = createRdbClient({ secretKey, region });
  const name = naming.resource('postgres');
  const instance = await client.findInstance(name);
  return { client, instanceId: instance?.id, name, region };
}

/** The managed PostgreSQL instance; throws before it exists. */
async function findDbInstance(context: InfraContext, secretKey: string) {
  const { client, instanceId, name, region } = await lookupDbInstance(context, secretKey);
  if (!instanceId) throw new Error(`no managed database instance named '${name}' in ${region}`);
  return { client, instanceId };
}

/** The instance's live public endpoints and the address each ACL rule admits, read over the RDB API (RelationalDatabasesReadOnly is enough). */
async function readDbExposure(context: InfraContext, secretKey: string): Promise<{ endpoints: RdbEndpoint[]; aclRules: string[] }> {
  const { client, instanceId } = await findDbInstance(context, secretKey);
  const [instance, rules] = await Promise.all([client.getInstance(instanceId), client.listAclRules(instanceId)]);
  return { endpoints: publicEndpoints(instance), aclRules: rules.map((rule) => rule.ip) };
}

/** The live public endpoints as `host:port`: none before the instance exists. */
export async function openDbEndpoints(context: InfraContext, secretKey: string): Promise<string[]> {
  const { client, instanceId } = await lookupDbInstance(context, secretKey);
  return instanceId ? publicEndpoints(await client.getInstance(instanceId)).map(endpointAddress) : [];
}

/** The live public endpoints, read with the observer key within `budgetMs`. Undefined without that key, without an answer in time and on any error, so the menu falls back to the config. */
export async function liveDbEndpoints(context: InfraContext, budgetMs = 4_000): Promise<string[] | undefined> {
  const { observer } = resolveOperatorIdentity();
  if (!observer) return undefined;
  const read = readDbExposure(context, observer.secretKey).then(
    (exposure) => exposure.endpoints.map(endpointAddress),
    () => undefined,
  );
  return within(budgetMs, read);
}

/** The converge `prepare` of every expose: the overlay whose config makes the `up` apply the ACL. {@link openEndpoint} then makes the endpoint. */
export function prepareExpose(context: InfraContext, acl: string): NonNullable<OperatorApplyOptions['prepare']> {
  return (env, stack) => {
    const overlay = writeExposureOverlay(context.stackPath, context.environment);
    pulumiConfigSet(env, stack, dbEndpointKey, 'true', { configFile: overlay });
    // Encrypt the ACL: it records the operator's source IP and must not sit in plaintext in the overlay.
    pulumiConfigSet(env, stack, dbAclKey, acl, { secret: true, configFile: overlay });
    return overlay;
  };
}

/**
 * The converge `prepare` of every close: delete every public endpoint over the RDB API and wait until a re-read of the instance shows none. The
 * `up` after it removes the ACL.
 */
export function prepareClose(context: InfraContext): NonNullable<OperatorApplyOptions['prepare']> {
  return async (env, stack) => {
    // Compat: stacks predating the overlay hold the exposure keys in the committed config.
    if (context.stackYaml?.includes(dbEndpointKey)) pulumiConfigRm(env, stack, dbEndpointKey);
    if (context.stackYaml?.includes(dbAclKey)) pulumiConfigRm(env, stack, dbAclKey);
    const { client, instanceId } = await findDbInstance(context, convergeSecretKey(env));
    const { deleted } = await closePublicEndpoints({
      getInstance: () => client.getInstance(instanceId),
      deleteEndpoint: (endpointId) => client.deleteEndpoint(endpointId),
      log: (line) => console.info(pc.dim(`  ${line}`)),
    });
    console.info(
      deleted.length > 0 ? `${checkMark} Deleted public endpoint ${deleted.join(', ')}.` : pc.dim('  The instance has no public endpoint.'),
    );
    return undefined;
  };
}

/**
 * Make the public endpoint over the RDB API once the converge applied the ACL, and wait until it is dialable. The Pulumi program never declares
 * it: the instance's `loadBalancer` is an always-present output, so the state keeps an endpoint `db-close` deleted, and a declared one is never
 * made again.
 */
export async function openEndpoint(context: InfraContext, env: NodeJS.ProcessEnv): Promise<RdbEndpoint> {
  const { client, instanceId } = await findDbInstance(context, convergeSecretKey(env));
  const { endpoint, created } = await openPublicEndpoint({
    getInstance: () => client.getInstance(instanceId),
    listAclRules: () => client.listAclRules(instanceId),
    createEndpoint: () => client.createLoadBalancerEndpoint(instanceId),
    log: (line) => console.info(pc.dim(`  ${line}`)),
  });
  if (created) console.info(`${checkMark} Made public endpoint ${endpointAddress(endpoint)}.`);
  return endpoint;
}

/** Converge with the exposure semantics: a throw or a declined retry loop is a hard stop. */
async function convergeOrEnd(
  context: InfraContext,
  operation: string,
  hooks: Pick<OperatorApplyOptions, 'prepare' | 'afterUp'>,
): Promise<{ env: NodeJS.ProcessEnv; stack: string }> {
  let result: Awaited<ReturnType<typeof runOperatorApply>>;
  try {
    result = await runOperatorApply(context, { operation, ...hooks });
  } catch (error) {
    if (endsAction(error)) throw error;
    console.error(`${crossMark} ${operation} stopped: ${errorMessage(error)}`);
    endAction(1);
  }
  if (!result.completed) {
    console.error(`${crossMark} converge did not complete; stack config may be partially applied. Re-run to finish.`);
    endAction(1);
  }
  return result;
}

/**
 * Open the database's public endpoint for scoped operator access: prompt for the client ACL (default the detected /32), converge with the operator key, print the admin DSN.
 * The endpoint is internet-reachable but restricted to the ACL; run `db-close` when finished.
 */
export async function runExposeDatabase(context: InfraContext): Promise<void> {
  console.info(pc.dim('\ndb-open: the database gets a temporary public address, open to your IP only.\n'));

  const detected = await detectPublicIp();
  const suggestion = detected ? `${detected}/32` : '';
  if (!detected) console.warn(`${warningMark} Could not detect your public IP: enter the client CIDR(s) yourself.`);

  let acl = '';
  await steps([
    async () => {
      // The prompt resolves only after `validate` accepts the answer: its parse is the one kept.
      await input({
        id: 'db-open.acl',
        message: 'Allow from',
        default: suggestion || undefined,
        validate: (value) => {
          const parsed = parseAclInput(value);
          if (parsed.ok) acl = parsed.cidrs.join(',');
          return parsed.ok || parsed.reason;
        },
      });
    },
    async () => {
      console.warn(`${warningMark} Anyone on the internet can reach this address; only ${pc.cyan(acl)} may connect.`);
      if (!(await confirm({ id: 'db-open.confirm', message: 'Open the database now?', default: false }))) {
        console.info('Aborted; no changes made.');
        endAction(0);
      }
    },
    // The key is a step of its own: Esc at it goes back to the question above. The apply below runs on the key the session keeps.
    async () => {
      await acquireOperatorKey(context);
    },
  ]);

  const { env, stack } = await convergeOrEnd(context, 'expose-db', { prepare: prepareExpose(context, acl) });
  const endpoint = await openEndpoint(context, env).catch((error: unknown) => {
    console.error(`${crossMark} db-open stopped: ${errorMessage(error)}. Run ${pointTo('db-close')} to undo the ACL.`);
    return endAction(1);
  });
  const { aclRules } = await readDbExposure(context, convergeSecretKey(env));
  if (aclRules.includes('0.0.0.0/0')) {
    console.error(
      `${crossMark} Public endpoint ${endpointAddress(endpoint)} admits every address (ACL: ${aclRules.join(', ')}). Run ${pointTo('db-close')} now.`,
    );
    endAction(1);
  }
  console.info(`${checkMark} Public endpoint ${endpointAddress(endpoint)} is open to ${aclRules.join(', ') || 'no address'}.`);
  const dsn = await readPublicDsn(env, stack, context, endpoint);
  if (!dsn) {
    console.warn(`${warningMark} No admin connection string: the stack has no database output, or the engine folder no admin password.`);
  } else {
    // The printed DSN carries no password: another account on the machine reads a process's arguments, not its environment.
    const url = new URL(dsn);
    const password = decodeURIComponent(url.password);
    url.password = '';
    // Verified TLS for the printed DSN, which carries the admin role and travels over the open endpoint.
    const caPath = writeDbCaFile(env, stack);
    const shownDsn = caPath ? hardenPublicDsn(url.href, caPath) : url.href;
    console.info(`\n${checkMark} ${pc.bold('Database exposed.')} Admin connection string, which holds no password:\n\n    ${pc.cyan(shownDsn)}\n`);
    const quotedPassword = `'${password.replaceAll("'", `'\\''`)}'`;
    console.info(`  ${pc.dim('Example, setting the password for this one command:')} PGPASSWORD=${quotedPassword} psql "${shownDsn}"`);
    if (!caPath) console.warn(`  ${warningMark} CA output unavailable; DSN left encrypt-only (sslmode=require). Re-run to pick up the CA.`);
  }
  console.info(`\n  ${pc.bold(`When finished, run ${pointTo('db-close')}: a deploy does not close it.`)}`);
}

/** Close the database's public endpoint: delete it over the RDB API, converge without the exposure config, and confirm the instance has none left. */
export async function runUnexposeDatabase(context: InfraContext): Promise<void> {
  console.info(pc.dim('\ndb-close: back to private.\n'));
  if (!(await confirm({ message: 'Close the public database endpoint now?', default: true }))) {
    console.info('Aborted; no changes made.');
    return;
  }

  let left: RdbEndpoint[] | undefined;
  await convergeOrEnd(context, 'unexpose-db', {
    prepare: prepareClose(context),
    afterUp: async (env) => {
      left = (await readDbExposure(context, convergeSecretKey(env))).endpoints;
    },
  });
  removeExposureOverlay(context.environment);

  if (!left) {
    console.warn(`${warningMark} Could not re-read the instance after the up; the delete before it was confirmed. Check ${pointTo('status')}.`);
  } else if (left.length > 0) {
    console.warn(`${warningMark} The instance has public endpoint ${left.map(endpointAddress).join(', ')} again. Re-run ${pointTo('db-close')}.`);
  } else {
    console.info(`\n${checkMark} ${pc.bold('Public endpoint closed.')} The database is private-only again.`);
  }
}
