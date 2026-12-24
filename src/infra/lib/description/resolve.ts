// review:unreviewed

import { posix } from 'node:path';
import type { z } from 'zod';
import { agentPortOffset, agentProfile, agentService } from '../../compose/machine';
import { databaseSecrets } from '../../resources/stores/postgres-managed';
import { appBucketName, bucketAccessApplication, bucketAccessSuffix, bucketKeySecretNames } from '../app-buckets';
import { frontendProxyDockerfile } from '../builder/builder-machine';
import { repositoryKeyName } from '../deploy/repository-key';
import { engineVariableSetter, proxyEnvNames } from '../env-suppliers';
import { type RuntimeSecretConfig, secretIdOf, storedNameOf, uploadsKeySecrets } from '../runtime-secrets-config';
import { principalSuffixes } from '../scaleway/principals';
import { databaseRoles, postgresRoleNames } from '../stores';
import { errorMessage } from '../utils/errors';
import { descriptionFiles, keyPath, prototypeKeys } from './merge';
import {
  type AppBucketConfig,
  type AppServiceConfig,
  type DatabaseConfig,
  type DescriptionFile,
  descriptionSchema,
  type EngineConfig,
  engineConfigSchema,
  type GeneralConfig,
  type ManagedKeyConfig,
  type ManagedKeyHalf,
  type ProxyHeaders,
  proxyHeadersSchema,
  strictKebab,
} from './schema';

/**
 * Reads one export of a file in the app root, at a path the resolver has checked stays inside it.
 * @returns the export's value, `undefined` when the file has no such export
 * @throws when the file does not load
 */
export type ImportExport = (path: string, exportName: string) => Promise<unknown>;

/** The registries of `cella/infra/description.yml` alone, which import nothing of the app: any module may read them before `APP_MODE` is set. */
export interface FileRegistries {
  appServices: Readonly<Record<string, AppServiceConfig>>;
  perProcessEnv: readonly string[];
  generalConfig: GeneralConfig;
  runtimeSecretsConfig: Readonly<Record<string, RuntimeSecretConfig>>;
  managedKeysConfig: Readonly<Record<string, ManagedKeyConfig>>;
  databaseConfig: DatabaseConfig;
  appBuckets: Readonly<Record<string, AppBucketConfig>>;
  /** The engine proxy's `headers` reference, which the app stage reads; undefined when no service runs the engine's proxy. */
  proxyHeadersReference: string | undefined;
}

/** What the mode's `appConfig` adds to the file registries, once checked against them. */
export interface AppRegistries {
  engineConfig: EngineConfig;
  /** The path of each `lbRoute: path` service's `appConfig` URL, by its slug: the load balancer and the host's ingress route it there. */
  pathPrefixes: ReadonlyMap<string, string>;
  /** Undefined when no service runs the engine's proxy. */
  proxyHeaders: ProxyHeaders | undefined;
  /** What each derived secret's function returns for `derivationProbe`, by its reference: a change to the function or what it calls moves it. */
  derivationProbes: Readonly<Record<string, string>>;
}

const fileName = descriptionFiles.template;

/** The `dockerfile` that names the engine's frontend proxy. */
const proxyDockerfile = 'engine:proxy';

/** The input each derived secret's function is called with once the mode loads, at least as long as a generated value. */
const derivationProbe = 'derivation-probe:the-engine-calls-each-derivation-with-this';

/** The slugs no service takes, each with the engine name it would collide with. */
const reservedSlugs: readonly [slug: string | RegExp, collision: string][] = [
  [agentService, "the agent's compose service and image"],
  [agentProfile, "the agent's compose profile, bake target and archive"],
  [/^builder(?:-|$)/, 'the builder machines: a build deletes every machine whose name starts with <prefix>-builder-'],
  ['compute', "the builder's security group, <prefix>-compute-sg"],
  ['default', 'a group of the bake definition'],
  ['services', 'a group of the bake definition'],
  ['engine', 'a group of the bake definition'],
  [/-release$/, "the release companion of the service named without '-release'"],
  [/-internal$/, "the internal load balancer pool of the service named without '-internal'"],
];

/** The base names a live stack's resources were created under, pinned to the shipped Pulumi URNs and Scaleway display names; renaming replaces the resources. */
export const createdBaseNames: Partial<Record<string, string>> = { backend: 'api', frontend: 'app' };

/** What a slug collides with only beside other services or on the default route, or undefined when it collides with nothing. */
function conditionalCollision(slug: string, entry: DescriptionFile['services'][string], file: DescriptionFile): string | undefined {
  const owner = Object.entries(createdBaseNames).find(([service, base]) => base === slug && Object.hasOwn(file.services, service))?.[0];
  if (owner) return `the load balancer resources of the service '${owner}', created under the base name '${slug}'`;
  if (slug === 'apex' && entry.lbRoute === 'default') return "the zone apex's DNS record and certificate, apex-dns and apex-cert";
  return undefined;
}

function rejectAt(path: string, message: string): never {
  throw new Error(`${fileName}: ${path}: ${message}`);
}

/** Parses with a schema, or throws one line per issue that names the key path. */
function parse<T extends z.ZodType>(schema: T, input: unknown, source: string): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const lines = result.error.issues.flatMap((issue) => {
    const keys = issue.code === 'unrecognized_keys' ? issue.keys.map((key) => [...issue.path, key]) : [issue.path];
    // A record key's own issue holds the rule it broke
    const message = issue.code === 'invalid_key' ? issue.issues.map((inner) => inner.message).join('; ') : issue.message;
    return keys.map((path) => `${source}: ${path.length > 0 ? keyPath(path) : '(root)'}: ${message}`);
  });
  throw new Error(lines.join('\n'));
}

/** Rejects a key a JavaScript object reads from its prototype, anywhere in the parsed file: zod drops such an entry from a record. */
function rejectPrototypeKeys(value: unknown, path: readonly string[] = []): void {
  if (typeof value !== 'object' || value === null) return;
  for (const [key, child] of Object.entries(value)) {
    if (prototypeKeys.has(key)) rejectAt(keyPath([...path, key]), 'is a key a JavaScript object reads from its prototype');
    rejectPrototypeKeys(child, [...path, key]);
  }
}

/** The variable a service's image reference reads its release tag from: `bg-jobs` gives `BG_JOBS_TAG`. */
export const imageTagVariable = (slug: string): string => `${slug.toUpperCase().replaceAll('-', '_')}_TAG`;

/** Whether a resolved service runs the engine's frontend proxy: every check of the proxy asks this. */
const isProxy = (service: Pick<AppServiceConfig, 'dockerfile'>): boolean => service.dockerfile === frontendProxyDockerfile;

/** Checks a reference's form: its file stays under `shared/` or `cella/infra/`, the folders the engine image holds. */
function referenceOf(reference: string, path: string): { file: string; exportName: string } {
  const [file, exportName] = reference.split('#');
  const relative = posix.normalize(file);
  if (!/^(?:shared|cella\/infra)\//.test(relative)) rejectAt(path, `'${reference}' names no file under shared/ or cella/infra/`);
  return { file: relative, exportName };
}

async function importReference(reference: string, path: string, importExport: ImportExport): Promise<unknown> {
  const { file, exportName } = referenceOf(reference, path);
  let value: unknown;
  try {
    value = await importExport(file, exportName);
  } catch (error) {
    rejectAt(path, `'${reference}' does not load: ${errorMessage(error)}`);
  }
  if (value === undefined) rejectAt(path, `'${file}' has no export '${exportName}'`);
  return value;
}

/**
 * Rejects an env key that is a runtime secret's variable, as Compose gives the `environment` line the win over the env file's value, or a
 * variable the engine sets.
 */
function rejectEnvKeys(path: string, entries: Readonly<Record<string, string>>, secretVariables: ReadonlySet<string>): void {
  for (const name of Object.keys(entries)) {
    if (secretVariables.has(name)) rejectAt(`${path}.${name}`, "is a runtime secret's variable, which the machine's env file holds");
    const setBy = engineVariableSetter(name);
    if (setBy) rejectAt(`${path}.${name}`, `is a variable the engine sets: ${setBy}`);
  }
}

/** Splits a service's env: a value holding `@{` becomes the placeholder `${NAME}` and a binding, any other value stays literal. */
function envOf(entries: Readonly<Record<string, string>>, proxy: boolean): Pick<AppServiceConfig, 'env' | 'bindings'> {
  const env: Record<string, string> = {};
  const bindings: Record<string, string> = {};
  for (const [name, value] of Object.entries(entries)) {
    if (value.includes('@{')) bindings[name] = value;
    env[name] = value.includes('@{') ? `\${${name}}` : value;
  }
  if (proxy) for (const name of proxyEnvNames) env[name] = `\${${name}}`;
  return { ...(Object.keys(env).length > 0 && { env }), ...(Object.keys(bindings).length > 0 && { bindings }) };
}

/**
 * A service's Dockerfile, normalized: the word `engine:proxy` names the engine's proxy, any other value a path inside the app. The builder
 * would bake from outside the checkout for an absolute path or a `..` segment, so neither is taken.
 */
function dockerfileOf(dockerfile: string | undefined, path: string): string | undefined {
  if (dockerfile === undefined) return undefined;
  if (dockerfile === proxyDockerfile) return frontendProxyDockerfile;
  if (dockerfile.startsWith('/') || dockerfile.split('/').includes('..')) {
    rejectAt(path, `takes ${proxyDockerfile} or a path inside the app, with no leading / and no .. segment`);
  }
  return posix.normalize(dockerfile);
}

/**
 * Rejects a port two listeners share. An internal listener on a public one's port would let the public LB pool reach the server-to-server
 * routes, and the single-process host publishes every service's ports beside its agent's.
 * @throws for an internal port or agent port another service holds, and an agent port outside the port range
 */
export function rejectPortCollisions(services: Readonly<Record<string, AppServiceConfig>>): void {
  const owners = new Map<number, string>();
  for (const [slug, { port }] of Object.entries(services)) owners.set(port, slug);
  for (const [slug, { internalPort }] of Object.entries(services)) {
    if (internalPort === undefined) continue;
    const owner = owners.get(internalPort);
    if (owner)
      rejectAt('services', `'${slug}' internalPort ${internalPort} is also the port of '${owner}': an internal listener needs a port of its own.`);
    owners.set(internalPort, slug);
  }
  for (const [slug, { port }] of Object.entries(services)) {
    const agentPort = port + agentPortOffset;
    const owner = owners.get(agentPort);
    if (agentPort > 65535 || owner) {
      rejectAt(
        'services',
        `'${slug}' port ${port} puts its agent port on ${agentPort}, ${owner ? `the port of '${owner}'` : 'outside the port range'}.`,
      );
    }
  }
}

function resolveServices(
  file: DescriptionFile,
  secretVariables: ReadonlySet<string>,
): { services: Record<string, AppServiceConfig>; proxyHeadersReference: string | undefined } {
  const services: Record<string, AppServiceConfig> = {};
  let proxyHeadersReference: string | undefined;
  for (const [slug, entry] of Object.entries(file.services)) {
    const path = `services.${slug}`;
    const collision =
      reservedSlugs.find(([reserved]) => (typeof reserved === 'string' ? reserved === slug : reserved.test(slug)))?.[1] ??
      conditionalCollision(slug, entry, file);
    if (collision) rejectAt(path, `is a name the engine takes for ${collision}`);
    const { dockerfile: stated, env = {}, headers, ...fields } = entry;
    const dockerfile = dockerfileOf(stated, `${path}.dockerfile`);
    const proxy = isProxy({ dockerfile });
    if (proxy && headers === undefined) rejectAt(`${path}.headers`, `the ${proxyDockerfile} service takes a reference to its header values`);
    if (!proxy && headers !== undefined) rejectAt(`${path}.headers`, `only the ${proxyDockerfile} service takes headers`);
    if (headers !== undefined) {
      if (proxyHeadersReference !== undefined) rejectAt(`${path}.dockerfile`, `only one service runs the ${proxyDockerfile}`);
      referenceOf(headers, `${path}.headers`);
      proxyHeadersReference = headers;
    }
    rejectEnvKeys(`${path}.env`, env, secretVariables);
    rejectEnvKeys(`${path}.release.env`, entry.release?.env ?? {}, secretVariables);
    services[slug] = {
      ...fields,
      image: `\${REGISTRY}/${entry.reusesImageOf ?? slug}:\${${imageTagVariable(slug)}:-latest}`,
      ...(dockerfile !== undefined && { dockerfile }),
      ...envOf(env, proxy),
    };
  }
  rejectPortCollisions(services);
  return { services, proxyHeadersReference };
}

function resolveSecrets(file: DescriptionFile, storedNames: Map<string, string>, importExport: ImportExport): Record<string, RuntimeSecretConfig> {
  const secrets: Record<string, RuntimeSecretConfig> = {};
  for (const [variable, entry] of Object.entries(file.runtimeSecrets)) {
    const path = `runtimeSecrets.${variable}`;
    const { secretName = storedNameOf(variable), required, generation, rotatable, derivedFrom, group, description, secret } = entry;
    const { services: named = [], images = [] } = entry;
    rejectUnknownServices(file, `${path}.services`, named);
    images.forEach((image, index) => {
      if (!Object.hasOwn(file.services, image) || file.services[image].reusesImageOf !== undefined) {
        rejectAt(`${path}.images.${index}`, `names no image '${image}': an image takes the slug of the service that builds it`);
      }
    });
    const runners = Object.entries(file.services).filter(([slug, service]) => images.includes(service.reusesImageOf ?? slug));
    const services = [...new Set([...named, ...runners.map(([slug]) => slug)])];
    if (generation === 'random' && entry.secretName === undefined) {
      rejectAt(`${path}.secretName`, 'a generated secret states its stored name: another name makes a new container with a new value');
    }
    if (rotatable !== undefined && generation !== 'random') rejectAt(`${path}.rotatable`, 'takes generation: random');
    if (generation && derivedFrom) rejectAt(`${path}.derivedFrom`, 'a derived secret takes no generation');
    if (required !== undefined && (generation || derivedFrom)) rejectAt(`${path}.required`, 'a generated or derived secret is always required');
    if (secret !== undefined && (generation || derivedFrom)) rejectAt(`${path}.secret`, 'takes a value the operator sets: the engine makes this one');
    if (entry.secretName === undefined && !strictKebab.test(secretName)) {
      rejectAt(`${path}.secretName`, `the default stored name '${secretName}' is no kebab-case name: state secretName`);
    }
    const owner = storedNames.get(secretName);
    if (owner) rejectAt(`${path}.secretName`, `'${secretName}' is also the stored name of ${owner}`);
    storedNames.set(secretName, `runtimeSecrets.${variable}`);
    const id = secretIdOf(variable);
    if (id in Object.prototype) rejectAt(path, `gives the id '${id}', a member every JavaScript object has`);
    if (Object.hasOwn(secrets, id)) rejectAt(path, `gives the id '${id}' of another variable`);

    const base = { secretName, description, envVar: variable, services, ...(group !== undefined && { group }) };
    if (generation === 'random') {
      secrets[id] = { ...base, required: true, valueSource: 'engine', generation, secret: true, ...(rotatable !== undefined && { rotatable }) };
    } else if (derivedFrom) {
      if (!Object.hasOwn(file.runtimeSecrets, derivedFrom.secret))
        rejectAt(`${path}.derivedFrom.secret`, `names no runtime secret '${derivedFrom.secret}'`);
      const withPath = `${path}.derivedFrom.with`;
      const reference = derivedFrom.with;
      referenceOf(reference, withPath);
      const derive = async (source: string): Promise<string> => {
        const fn = await importReference(reference, withPath, importExport);
        if (typeof fn !== 'function') rejectAt(withPath, `'${reference}' is no function`);
        const value: unknown = await fn(source);
        if (typeof value !== 'string') rejectAt(withPath, `'${reference}' returned no string`);
        return value;
      };
      secrets[id] = {
        ...base,
        required: true,
        valueSource: 'engine',
        generation: 'manual',
        secret: true,
        derivedFrom: { secretId: secretIdOf(derivedFrom.secret), reference, derive },
      };
    } else {
      secrets[id] = { ...base, required: required ?? false, valueSource: 'operator', generation: 'manual', secret: secret ?? true };
    }
  }
  return secrets;
}

function resolveManagedKeys(file: DescriptionFile): Record<string, ManagedKeyConfig> {
  const keys: Record<string, ManagedKeyConfig> = {};
  const engineSuffixes = new Set<string>(Object.values(principalSuffixes));
  for (const [id, entry] of Object.entries(file.managedKeys)) {
    if (engineSuffixes.has(entry.suffix) || entry.suffix.startsWith('bucket-')) {
      rejectAt(`managedKeys.${id}.suffix`, `'${entry.suffix}' names an engine principal, whose application and keys this key would take over`);
    }
    const assign: Partial<Record<ManagedKeyHalf, string>> = {};
    for (const field of ['accessKey', 'secretKey'] as const) {
      const variable = entry.assign[field];
      if (variable === undefined) continue;
      if (!Object.hasOwn(file.runtimeSecrets, variable)) rejectAt(`managedKeys.${id}.assign.${field}`, `names no runtime secret '${variable}'`);
      assign[field] = secretIdOf(variable);
    }
    keys[id] = { ...entry, assign };
  }
  return keys;
}

/** The names a login of the app's may not take: an engine role's SQL name or password key, and the superuser of a host's database. */
const engineLoginNames = new Set<string>([...databaseRoles, ...Object.values(postgresRoleNames), 'postgres']);

/** Rejects a service list's entry the description declares no service for. */
function rejectUnknownServices(file: DescriptionFile, path: string, services: readonly string[]): void {
  services.forEach((slug, index) => {
    if (!Object.hasOwn(file.services, slug)) rejectAt(`${path}.${index}`, `names no service '${slug}'`);
  });
}

/**
 * Takes the variable and stored name of a value the engine fills. Rejected when `runtimeSecrets` declares the variable too, another
 * secret holds it, or the stored name is no kebab-case name or another's.
 */
function takeVariable(
  file: DescriptionFile,
  path: string,
  names: { variable: string; secretName: string },
  storedNames: Map<string, string>,
  secretVariables: Set<string>,
): void {
  const { variable, secretName } = names;
  if (Object.hasOwn(file.runtimeSecrets, variable)) {
    rejectAt(path, `'${variable}' is also declared in runtimeSecrets: remove that entry, as the engine fills this variable`);
  }
  if (secretVariables.has(variable)) rejectAt(path, `'${variable}' is the variable of another secret`);
  if (!strictKebab.test(secretName)) rejectAt(path, `gives the stored name '${secretName}', which is no kebab-case name`);
  const owner = storedNames.get(secretName);
  if (owner) rejectAt(path, `gives the stored name '${secretName}', which is also the stored name of ${owner}`);
  storedNames.set(secretName, path);
  secretVariables.add(variable);
}

/**
 * Checks the database's logins: a name no engine role takes, services the description declares, and a variable whose stored name and
 * variable no other secret holds. Each login's stored name and variable are then taken.
 */
function validateLogins(
  file: DescriptionFile,
  logins: NonNullable<DatabaseConfig['logins']>,
  storedNames: Map<string, string>,
  secretVariables: Set<string>,
): void {
  for (const [name, { variable, services }] of Object.entries(logins)) {
    const path = `database.logins.${name}`;
    if (engineLoginNames.has(name) || name.startsWith('pg_')) rejectAt(path, `'${name}' is a role the engine or PostgreSQL keeps`);
    rejectUnknownServices(file, `${path}.services`, services);
    takeVariable(file, `${path}.variable`, { variable, secretName: storedNameOf(variable) }, storedNames, secretVariables);
  }
}

/** The ids the engine's own buckets take after the slug (lib/naming.ts and the state bucket's name). */
const engineBucketIds = new Set(['frontend', 'boot-diag', 'pulumi-state']);

/**
 * Checks the app's buckets: an id none of the engine's buckets takes, services the description declares, one application per access, and
 * variables no other secret holds, which are then taken.
 */
function resolveBuckets(file: DescriptionFile, storedNames: Map<string, string>, secretVariables: Set<string>): Record<string, AppBucketConfig> {
  const buckets: Record<string, AppBucketConfig> = {};
  // Two accesses whose names join alike would share one application and its key
  const applications = new Map<string, string>();
  for (const [id, { versioned = false, path, access }] of Object.entries(file.buckets ?? {})) {
    const at = `buckets.${id}`;
    if (engineBucketIds.has(id)) rejectAt(at, `'${id}' gives the name of one of the engine's buckets`);
    if (path) {
      rejectUnknownServices(file, `${at}.path.services`, path.services);
      takeVariable(file, `${at}.path.variable`, { variable: path.variable, secretName: storedNameOf(path.variable) }, storedNames, secretVariables);
    }
    for (const [name, entry] of Object.entries(access)) {
      const accessPath = `${at}.access.${name}`;
      const application = bucketAccessSuffix(id, name);
      const other = applications.get(application);
      if (other) rejectAt(accessPath, `gives the application name of ${other}`);
      applications.set(application, accessPath);
      rejectUnknownServices(file, `${accessPath}.services`, entry.services);
      const secretNames = bucketKeySecretNames(id, name);
      for (const half of ['accessKey', 'secretKey'] as const) {
        const names = { variable: entry.variables[half], secretName: secretNames[half] };
        takeVariable(file, `${accessPath}.variables.${half}`, names, storedNames, secretVariables);
      }
    }
    buckets[id] = { versioned, ...(path && { path }), access };
  }
  return buckets;
}

/**
 * The file stage: turns the parsed description into the registries the engine reads before `APP_MODE` is set. It imports nothing: a
 * derived secret's `derive` imports its function through `importExport` when it is first called.
 * @throws on an unknown key, a wrong type or a broken rule, naming the key's path
 */
export function resolveFile(file: unknown, importExport: ImportExport): FileRegistries {
  rejectPrototypeKeys(file);
  const description = parse(descriptionSchema, file, fileName);

  // The runtime folder's containers and the env file's variables beside the description's own: the engine's and the database's
  const storedNames = new Map<string, string>([
    [repositoryKeyName, 'the repository read key'],
    ...uploadsKeySecrets.map(({ secretName }) => [secretName, 'the uploads key'] as const),
  ]);
  const secretVariables = new Set<string>([...Object.keys(description.runtimeSecrets), ...uploadsKeySecrets.map(({ envVar }) => envVar)]);
  const { secretConsumers, logins } = description.database;
  for (const secret of databaseSecrets({ secretConsumers })) {
    storedNames.set(secret.secretName, 'the database');
    secretVariables.add(secret.envVar);
  }
  if (logins !== undefined) validateLogins(description, logins, storedNames, secretVariables);
  const appBuckets = resolveBuckets(description, storedNames, secretVariables);

  const { services, proxyHeadersReference } = resolveServices(description, secretVariables);
  return {
    appServices: services,
    perProcessEnv: description.perProcessEnv,
    generalConfig: description.general,
    runtimeSecretsConfig: resolveSecrets(description, storedNames, importExport),
    managedKeysConfig: resolveManagedKeys(description),
    databaseConfig: description.database,
    appBuckets,
    proxyHeadersReference,
  };
}

/** Scaleway's longest bucket name. */
const maxBucketName = 63;
/** IAM's longest application or policy name. */
const maxIamName = 64;

/** Rejects an app bucket whose name, or an access whose policy's name, the mode's slug makes too long, and a bucket named as an upload bucket. */
function validateBucketNames(buckets: FileRegistries['appBuckets'], config: EngineConfig): void {
  for (const [id, bucket] of Object.entries(buckets)) {
    const name = appBucketName(config.slug, id);
    if (name.length > maxBucketName) rejectAt(`buckets.${id}`, `makes the bucket name '${name}', over the ${maxBucketName} characters one takes`);
    if (name === config.s3.publicBucketName || name === config.s3.privateBucketName) {
      rejectAt(`buckets.${id}`, `makes the bucket name '${name}', which an upload bucket has`);
    }
    for (const access of Object.keys(bucket.access)) {
      const policy = `${bucketAccessApplication(config.slug, config.mode, id, access)}-policy`;
      if (policy.length > maxIamName) {
        rejectAt(`buckets.${id}.access.${access}`, `makes the IAM policy name '${policy}', over the ${maxIamName} characters one takes`);
      }
    }
  }
}

const shown = (value: unknown): string => (value === undefined ? 'none' : JSON.stringify(value));

/** A path the load balancer routes: it matches the raw start of a request's path, where a nested or uppercase one takes other traffic. */
const routedPath = /^\/[a-z0-9-]+$/;

/**
 * Reads the path of each `lbRoute: path` service from its `appConfig` URL, and rejects a port or internal port the file states where the
 * mode's `appConfig.services.<slug>` gives another. A routed service without a URL, with a path of more than one lowercase segment or with
 * the path of another service is rejected. So is a service without `lbRoute: path` that an enabled `appConfig` URL serves under a path of
 * the app's host: the load balancer would send that path to the proxy.
 * @returns the path of each `lbRoute: path` service, by its slug
 */
function resolveEndpoints(services: FileRegistries['appServices'], config: EngineConfig): Map<string, string> {
  const appHost = URL.parse(config.frontendUrl)?.host;
  const pathPrefixes = new Map<string, string>();
  for (const [slug, service] of Object.entries(services)) {
    const endpoint = Object.hasOwn(config.services, slug) ? config.services[slug] : undefined;
    const url = endpoint?.publicUrl === undefined ? undefined : URL.parse(endpoint.publicUrl);
    if (service.lbRoute === 'path') {
      const source = `appConfig.services.${slug}.publicUrl`;
      const path = url?.pathname;
      if (path === undefined) rejectAt(`services.${slug}.lbRoute`, `is 'path' where ${source} gives no path to route`);
      if (!routedPath.test(path)) {
        rejectAt(
          `services.${slug}.lbRoute`,
          `is 'path' where ${source} serves it under '${path}': a path route takes one lowercase segment, as '/api'`,
        );
      }
      const owner = [...pathPrefixes].find(([, taken]) => taken === path)?.[0];
      if (owner !== undefined) rejectAt(`services.${slug}.lbRoute`, `is 'path' where ${source} gives '${path}', the path of '${owner}'`);
      pathPrefixes.set(slug, path);
    }
    if (!endpoint) continue;
    const compare = (field: string, stated: unknown, configured: unknown) => {
      if (stated !== configured) {
        rejectAt(`services.${slug}.${field}`, `states ${shown(stated)} where appConfig.services.${slug}.${field} gives ${shown(configured)}`);
      }
    };
    // The proxy listens on a port of its own: appConfig's frontend port is the dev server's.
    if (!isProxy(service)) compare('port', service.port, endpoint.port);
    compare('internalPort', service.internalPort, endpoint.internalPort);
    if (service.lbRoute !== 'path' && !isProxy(service) && endpoint.enabled !== false && url && url.host === appHost && url.pathname !== '/') {
      rejectAt(
        `services.${slug}.lbRoute`,
        `takes 'path', as appConfig.services.${slug}.publicUrl serves it under '${url.pathname}' of the app's host`,
      );
    }
  }
  return pathPrefixes;
}

/**
 * The app stage: checks the mode's `appConfig` against the file registries, reads each routed service's path from it and reads the app's
 * references.
 * @param mode the `APP_MODE` the entry point set
 * @throws for an `appConfig` of another mode, a port or internal port that differs from the file's, a routed service without a path of
 * its own, or a reference that names no file, no export or the wrong kind of value
 */
export async function resolveApp(
  files: Pick<FileRegistries, 'appServices' | 'runtimeSecretsConfig' | 'proxyHeadersReference' | 'appBuckets'>,
  appConfig: unknown,
  mode: string | undefined,
  importExport: ImportExport,
): Promise<AppRegistries> {
  const engineConfig = parse(engineConfigSchema, appConfig, 'appConfig');
  if (engineConfig.mode !== mode) {
    throw new Error(
      `appConfig: mode '${engineConfig.mode}' loaded where APP_MODE is ${mode === undefined ? 'unset' : `'${mode}'`}: the entry point sets APP_MODE before the app stage loads.`,
    );
  }
  const pathPrefixes = resolveEndpoints(files.appServices, engineConfig);
  validateBucketNames(files.appBuckets, engineConfig);

  let proxyHeaders: ProxyHeaders | undefined;
  const { proxyHeadersReference: headers } = files;
  if (headers !== undefined) {
    const slug = Object.entries(files.appServices).find(([, service]) => isProxy(service))?.[0];
    const path = `services.${slug}.headers`;
    proxyHeaders = parse(proxyHeadersSchema, await importReference(headers, path, importExport), `${fileName}: ${path}`);
  }

  const derivationProbes: Record<string, string> = {};
  for (const secret of Object.values(files.runtimeSecretsConfig)) {
    if (!secret.derivedFrom) continue;
    const { reference } = secret.derivedFrom;
    const path = `runtimeSecrets.${secret.envVar}.derivedFrom.with`;
    const fn = await importReference(reference, path, importExport);
    if (typeof fn !== 'function') rejectAt(path, `'${reference}' is no function`);
    let probed: unknown;
    try {
      probed = await fn(derivationProbe);
    } catch (error) {
      rejectAt(path, `'${reference}' throws on the engine's probe input: ${errorMessage(error)}`);
    }
    if (typeof probed !== 'string') rejectAt(path, `'${reference}' returned no string`);
    derivationProbes[reference] = probed;
  }

  return { engineConfig, pathPrefixes, proxyHeaders, derivationProbes };
}
