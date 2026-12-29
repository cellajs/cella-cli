// review:unreviewed

import { z } from 'zod';
import { withFormerKey } from '../../../utils/app';
import { environments } from '../stack/environment';

/** A value fixed for every mode, or one per mode. */
const perMode = <T extends z.ZodType>(value: T) => z.union([value, z.partialRecord(z.enum(environments), value)]);

/** Lowercase kebab-case: a service slug, a stored secret name, the app's slug. */
const kebab = z.string().regex(/^[a-z][a-z0-9-]*$/, 'takes lowercase kebab-case');

/** Kebab-case with no leading, trailing or doubled hyphen: what a stored name the engine derives must be. */
export const strictKebab = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** A bucket's id or an access's name, which the names of the bucket, its applications and their policies end in. */
const nameSegment = z.string().regex(strictKebab, 'takes kebab-case with no hyphen at its end or doubled');

/** A service's slug: a key of the description's `services`. */
export type ServiceName = string;

/** An environment variable's name, as a regular expression's source: an `env` key, a runtime secret's key, a `${NAME}` of the Compose file. */
export const variableName = '[A-Z_][A-Z0-9_]*';

const variable = z.string().regex(new RegExp(`^${variableName}$`), 'takes an upper-case variable name');

/** `'<path from the app root>#<export>'`, the path under `shared/` or `cella/infra/`: the engine image holds those two folders alone. */
const referenceSchema = z
  .string()
  .regex(/^(?:shared|cella\/infra)\/[^#]+#[A-Za-z_$][\w$]*$/, "takes a reference '<path>#<export>' to a file under shared/ or cella/infra/");

/** A `#` after whitespace, where the unquoted line of a machine's static env file ends its value. */
const commentStart = /\s#/;

/** An env value: Compose would interpolate a `$` of it, and the static env file it may reach cuts it at a `#` after whitespace. */
const envValue = z
  .string()
  .regex(/^[^$]*$/, 'takes no $, as the file takes no Compose placeholder: write @{<service>.<property>} for a value the engine fills')
  .refine((value) => !commentStart.test(value), 'takes no # after whitespace: the env file a machine reads would cut the value there');

/** A service's environment: each key becomes a variable of its container. */
const envMap = z.record(variable, envValue);

/** An entry of `services`: one container the engine deploys, keyed by its slug. */
export const serviceSchema = z.strictObject({
  /** Signs S3 requests (uploads, presigned URLs) with the uploads key: the upload buckets exist, and its env file holds the key. */
  s3Access: z.boolean().optional(),
  /** The one port the service listens on: its pools forward there, and its health check and agent port follow it. */
  port: z.int().min(1),
  /** The health check's grace window before failed probes count, about the container's cold boot. */
  startPeriod: z.string(),
  /** `start-first` serves the new machine beside the old behind the LB; `stop-first` frees a singleton, as the CDC replication slot, first. */
  replacementStrategy: z.enum(['start-first', 'stop-first']),
  /** A one-shot step a new machine runs before the service starts, gated on exit 0: the service image as a companion, with this env. */
  release: z.strictObject({ env: envMap.optional() }).optional(),
  /** This service's role switches first, as the primary, and under singleVM its machine is the host. At most one enabled service sets it. */
  primaryRollout: z.boolean().optional(),
  /** How the old machine drains off the LB: `requests` lets in-flight requests finish, `reconnect` lets WebSocket clients re-dial the new one. */
  drainPolicy: z.enum(['requests', 'reconnect']).optional(),
  /** Seconds a draining machine keeps its connections after its check turned red; defaults to 0. */
  drainSeconds: z.number().min(0).optional(),
  /** `default` is the LB's fallback backend, `path` the path of its `appConfig` URL on the app origin, unstripped. Absent keeps it internal. */
  lbRoute: z.enum(['default', 'path']).optional(),
  /** Long-lived LB timeouts (1h server and tunnel) for a service that speaks WebSockets through the LB. */
  lbWebsockets: z.boolean().optional(),
  /** A second listener for server-to-server routes, which only the private ACL-guarded LB frontend reaches, on a port no listener shares. */
  internalPort: z.int().min(1).max(65535).optional(),
  /** The service whose image this one runs (mcp runs the backend's). CI builds no image for it. */
  reusesImageOf: kebab.optional(),
  /** A path, or `engine:proxy` for the engine's frontend proxy. */
  dockerfile: z.string().optional(),
  /** The build stage (`docker build --target`) of a multi-target `dockerfile`. */
  target: z.string().optional(),
  /**
   * Under singleVM: absent folds the service into the host's process, `host` runs it as a second container on the host's machine, and `vm`
   * gives it a machine of its own, for a service the API does not start.
   */
  placement: z.enum(['vm', 'host']).optional(),
  /** The service's machine type: one for every mode, or one per mode. */
  instanceType: perMode(z.string()),
  /** Linux capabilities the container keeps; Compose drops every other one. */
  capabilities: z.array(z.string()).optional(),
  /** A value holding `@{` is a binding template; any other value is literal. */
  env: envMap.optional(),
  /** Injects `NODE_ENV`, `APP_MODE` and `TZ`; defaults to true, false for the SPA proxy. */
  includeStandardEnv: z.boolean().optional(),
  /** Mounts `.env` and `.env.runtime`; defaults to true, false for the SPA proxy. */
  includeEnvFile: z.boolean().optional(),
  /** The proxy's header values: required on the `engine:proxy` service, rejected on any other. */
  headers: referenceSchema.optional(),
});

/** A service as the loader resolves it: the image it names, and each env value that holds `@{` as a `${NAME}` placeholder and its binding. */
export type AppServiceConfig = Omit<z.infer<typeof serviceSchema>, 'headers'> & {
  image: string;
  /** The binding templates of the env's placeholders, which a deploy resolves into a machine's static env (lib/deploy/static-env.ts). */
  bindings?: Record<string, string>;
};

export type AppServices = Readonly<Record<string, AppServiceConfig>>;

/** Whether a service runs inside the host's process under singleVM: every one but the host itself and those that state a `placement`. */
export const foldsIntoHost = (service: Pick<AppServiceConfig, 'primaryRollout' | 'placement'>): boolean =>
  !service.primaryRollout && service.placement === undefined;

/** An entry of `runtimeSecrets`, keyed by its variable: it reaches its `services` and every service that runs one of its `images`. */
export const runtimeSecretSchema = z
  .strictObject({
    description: z.string().min(1),
    services: z.array(kebab).min(1).optional(),
    /** Each image under the slug of the service that builds it: a service with `reusesImageOf` runs it too. */
    images: z.array(kebab).min(1).optional(),
    /**
     * Defaults to the variable in kebab-case, except on a generated secret, which states it. Pulumi names the secret's resources by it, so
     * it never changes.
     */
    secretName: kebab.optional(),
    required: z.boolean().optional(),
    generation: z.literal('random').optional(),
    /** What a rotation does with the generated value: `true` replaces it, `list` adds a key to it and later drops the older one. */
    rotatable: z.union([z.boolean(), z.literal('list')], 'takes true, false or list').optional(),
    group: z.string().optional(),
    derivedFrom: z.strictObject({ secret: variable, with: referenceSchema }).optional(),
    /** False for a value the operator sets that is no secret, such as an email address or a public client id: `env` shows it as it is typed. */
    secret: z.boolean().optional(),
  })
  .refine((entry) => entry.services !== undefined || entry.images !== undefined, 'takes services, images or both');

/** The provider's levels a login takes on the app database. Scaleway also reads back `custom` and `none`, which no login is given. */
const loginLevels = ['readonly', 'readwrite', 'all'] as const;
export type LoginLevel = (typeof loginLevels)[number];

/** A login's SQL role name, which no SQL text quotes. */
const loginName = z
  .string()
  .max(63)
  .regex(/^[a-z][a-z0-9_]*$/, 'takes a lowercase SQL name of letters, digits and underscores');

/** An entry of the database's `logins`, keyed by its SQL role name: a login of the app's own and the runtime secret its connection string fills. */
const loginSchema = z.strictObject({
  /** The provider's level on the app database, which the apply sets once; the app's migrations take back the table rights it gives. */
  level: z.enum(loginLevels),
  variable,
  services: z.array(kebab).min(1),
});

/** `database`: the services that read each of the managed database's secrets, and the app's own logins on it. */
const databaseSchema = z.strictObject({
  secretConsumers: z.strictObject({ runtime: z.array(kebab), admin: z.array(kebab), cdc: z.array(kebab), yjs: z.array(kebab), ca: z.array(kebab) }),
  logins: z.record(loginName, loginSchema).optional(),
});

export type DatabaseConfig = z.infer<typeof databaseSchema>;

/** What an access may do with its bucket's objects. `read` lists them too. */
export const bucketRights = ['read', 'write', 'delete'] as const;
export type BucketRight = (typeof bucketRights)[number];

/** A bucket policy holds at most ten statements: the operators' one, and one per access. */
const maxBucketAccesses = 9;

/** An access of an app bucket, keyed by its name: an application of its own with the rights of its key, and the variables its halves fill. */
const bucketAccessSchema = z.strictObject({
  rights: z.array(z.enum(bucketRights)).min(1),
  services: z.array(kebab).min(1),
  variables: z.strictObject({ accessKey: variable, secretKey: variable }),
});

/** An entry of `buckets`, keyed by its id: a private bucket of the app's and a key per access. */
export const bucketSchema = z.strictObject({
  /** Keeps each object's earlier versions, as long as the database's backups: a bucket of irreplaceable files opts in. Defaults to false. */
  versioned: z.boolean().optional(),
  /** The runtime secret that holds the bucket as an `s3://` path, and the services that read it. */
  path: z.strictObject({ variable, services: z.array(kebab).min(1) }).optional(),
  access: z
    .record(nameSegment, bucketAccessSchema)
    .refine(
      (access) => Object.keys(access).length <= maxBucketAccesses,
      `takes at most ${maxBucketAccesses} accesses: a bucket policy holds ten statements, one of them the operators'`,
    ),
});

export type AppBucketConfig = Omit<z.infer<typeof bucketSchema>, 'versioned'> & { versioned: boolean };

/** An entry of `managedKeys`: a scoped Scaleway key the operator creates, and the runtime secrets its halves fill. */
export const managedKeySchema = z.strictObject({
  /** The IAM application's and policy's name end, `<slug>-<mode>-<suffix>`, and the prefix of the API key's description. */
  suffix: z.string(),
  /** The key's name in prompts and summaries. */
  label: z.string(),
  /** The IAM application's description in the Scaleway console. */
  appDescription: z.string(),
  /** The IAM policy's description in the Scaleway console. */
  policyDescription: z.string(),
  /** The project-scoped permission sets the key's policy holds. */
  permissionSets: z.array(z.string()),
  /** The opt-in prompt: creating the key always waits on the operator. */
  prompt: z.strictObject({ message: z.string(), default: z.boolean() }),
  /** Each key half's runtime secret, named by its variable. */
  assign: z.strictObject({ accessKey: variable.optional(), secretKey: variable.optional() }),
});

/** A managed key as the loader resolves it: `assign` names each half's runtime secret by its id. */
export type ManagedKeyConfig = z.infer<typeof managedKeySchema>;

/** A half of a managed key: a single-token key fills only `secretKey`. */
export type ManagedKeyHalf = keyof ManagedKeyConfig['assign'];

const generalSchema = z.strictObject({
  /** The machines' image: a name resolves to the newest matching Scaleway image when a deploy makes a machine, a UUID pins one. */
  compute: z.strictObject({ image: z.string() }),
  database: z.strictObject({
    /** The managed PostgreSQL node type, as `DB-DEV-S`. */
    nodeType: perMode(z.string()),
    /** The volume's size. */
    volumeSizeGb: perMode(z.number()),
    /**
     * PostgreSQL's `max_connections`, in the range Scaleway lists for PostgreSQL 17; without it the instance keeps Scaleway's 100.
     * A change takes effect through a restart of the instance, which ends every open connection.
     */
    maxConnections: perMode(z.int().min(50).max(10_000)).optional(),
  }),
  /**
   * The load balancer's type, which caps its open connections and bandwidth; defaults to `LB-S`, 20,000 connections and 200 Mbit/s.
   * A change resizes it in place, and it can be unreachable for a few seconds.
   */
  loadBalancer: z.strictObject({ type: perMode(z.string()) }).optional(),
  /** Days a replaced release's assets stay, counted from the publish that replaced it. */
  assets: z.strictObject({ retentionDays: perMode(z.number()) }),
  /** Minutes between the main job's scheduled runs. */
  schedule: z.strictObject({ everyMinutes: perMode(z.int().min(1).max(60)) }),
});

export type GeneralConfig = z.infer<typeof generalSchema>;

/** `cella/infra/description.yml`: the app's services, secrets, database, keys and general settings. */
export const descriptionSchema = z.strictObject({
  general: generalSchema,
  perProcessEnv: z.array(variable),
  services: z.record(kebab, serviceSchema),
  runtimeSecrets: z.record(variable, runtimeSecretSchema),
  database: databaseSchema,
  managedKeys: z.record(z.string(), managedKeySchema),
  buckets: z.record(nameSegment, bucketSchema).optional(),
});

export type DescriptionFile = z.infer<typeof descriptionSchema>;

/**
 * A header value the Caddyfile writes inside double quotes: a quote, a backslash, a placeholder brace, `$` or a backtick would change it.
 * It travels in the static env file, which cuts it at a `#` after whitespace.
 */
const headerValue = z
  .string()
  .regex(/^[^"\\{}$`\p{Cc}]*$/u, 'takes no double quote, backslash, brace, $, backtick or control character')
  .refine((value) => !commentStart.test(value), 'takes no # after whitespace: the env file a machine reads would cut the value there');

/** The proxy's response headers, which the engine supplies to its env. */
export const proxyHeadersSchema = z.strictObject({ csp: headerValue, embedCsp: headerValue, permissionsPolicy: headerValue });

export type ProxyHeaders = z.infer<typeof proxyHeadersSchema>;

const engineConfigFields = z.object({
  /**
   * The prefix of every Scaleway resource and bucket, a machine's `/etc/<slug>` and the `::<slug>::` serial marker of its first-boot
   * script: kebab-case keeps each shell use of it safe without quoting.
   */
  slug: kebab,
  /** The app's own slug, the same in every environment: it names what the app has one of, the operator and the observer. */
  appSlug: kebab,
  /** Deploys accept 'production' or 'staging'. */
  mode: z.string(),
  /** The registered DNS zone the app deploys under: 'localhost' disables deploys. */
  domain: z.string(),
  frontendUrl: z.string(),
  apiUrl: z.string(),
  /** The backend co-hosts every enabled service in its process. */
  singleVM: z.boolean(),
  s3: z.object({
    region: z.string(),
    host: z.string(),
    publicBucketName: z.string(),
    privateBucketName: z.string(),
    publicCDNUrl: z.string(),
    privateCDNUrl: z.string(),
  }),
  services: z.record(
    z.string(),
    z.object({ enabled: z.boolean().optional(), publicUrl: z.string().optional(), port: z.int().optional(), internalPort: z.int().optional() }),
  ),
  retention: z.object({ backupDays: z.number() }),
});

/** The engine's part of the app's `appConfig`: every other field is dropped. */
export const engineConfigSchema = withFormerKey(engineConfigFields, 'apiUrl', 'backendUrl');

/** The fields of `appConfig` the engine reads: a new one belongs in this schema and in the applied description (lib/deploy/app-description.ts). */
export type EngineConfig = z.infer<typeof engineConfigSchema>;
