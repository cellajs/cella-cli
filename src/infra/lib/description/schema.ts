import { z } from 'zod';
import { withFormerKey } from '../../../utils/app';
import { bucketRights } from '../app-buckets';
import { environments } from '../stack/environment';
import { loginLevels } from '../stores';

/** A value fixed for every mode, or one per mode. */
const perMode = <T extends z.ZodType>(value: T) => z.union([value, z.partialRecord(z.enum(environments), value)]);

/** Lowercase kebab-case: a service slug, a stored secret name, the app's slug. */
const kebab = z.string().regex(/^[a-z][a-z0-9-]*$/, 'takes lowercase kebab-case');

/** An environment variable's name, as a regular expression's source: an `env` key, a runtime secret's key, a `${NAME}` of the Compose file. */
export const variableName = '[A-Z_][A-Z0-9_]*';

const variable = z.string().regex(new RegExp(`^${variableName}$`), 'takes an upper-case variable name');

/** `'<path from the app root>#<export>'`, the path under `shared/` or `cella/infra/`: the engine image holds those two folders alone. */
export const referenceSchema = z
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
  s3Access: z.boolean().optional(),
  port: z.int().min(1),
  startPeriod: z.string(),
  replacementStrategy: z.enum(['start-first', 'stop-first']),
  release: z.strictObject({ env: envMap.optional() }).optional(),
  primaryRollout: z.boolean().optional(),
  drainPolicy: z.enum(['requests', 'reconnect']).optional(),
  drainSeconds: z.number().min(0).optional(),
  lbRoute: z.enum(['default', 'path']).optional(),
  lbWebsockets: z.boolean().optional(),
  internalPort: z.int().optional(),
  pathPrefix: z.templateLiteral(['/', z.string()]).optional(),
  reusesImageOf: kebab.optional(),
  /** A path, or `engine:proxy` for the engine's frontend proxy. */
  dockerfile: z.string().optional(),
  target: z.string().optional(),
  coHosted: z.boolean().optional(),
  placement: z.enum(['vm', 'host']).optional(),
  instanceType: perMode(z.string()),
  capabilities: z.array(z.string()).optional(),
  /** A value holding `@{` is a binding template; any other value is literal. */
  env: envMap.optional(),
  includeStandardEnv: z.boolean().optional(),
  includeEnvFile: z.boolean().optional(),
  /** The proxy's header values: required on the `engine:proxy` service, refused on any other. */
  headers: referenceSchema.optional(),
});

/** An entry of `runtimeSecrets`, keyed by its variable. */
export const runtimeSecretSchema = z.strictObject({
  description: z.string().min(1),
  services: z.array(kebab).min(1),
  /**
   * Defaults to the variable in kebab-case, except on a generated secret, which states it. Pulumi names the secret's resources by it, so
   * it never changes.
   */
  secretName: kebab.optional(),
  required: z.boolean().optional(),
  generation: z.literal('random').optional(),
  rotatable: z.boolean().optional(),
  group: z.string().optional(),
  derivedFrom: z.strictObject({ secret: variable, with: referenceSchema }).optional(),
  /** False for a value the operator sets that is no secret, such as an email address or a public client id: `env` shows it as it is typed. */
  secret: z.boolean().optional(),
});

/** A login's SQL role name, which no SQL text quotes. */
const loginName = z
  .string()
  .max(63)
  .regex(/^[a-z][a-z0-9_]*$/, 'takes a lowercase SQL name of letters, digits and underscores');

/** An entry of a store's `logins`, keyed by its SQL role name: a login of the app's own and the runtime secret its connection string fills. */
const loginSchema = z.strictObject({
  /** The provider's level on the app database, which the apply sets once; the app's migrations take back the table rights it gives. */
  level: z.enum(loginLevels),
  variable,
  services: z.array(kebab).min(1),
});

/** An entry of `stores`: a database, the services that read each of its secrets and the app's own logins on it. */
export const storeSchema = z.strictObject({
  kind: z.enum(['postgres-managed']),
  secretConsumers: z.strictObject({ runtime: z.array(kebab), admin: z.array(kebab), cdc: z.array(kebab), yjs: z.array(kebab), ca: z.array(kebab) }),
  logins: z.record(loginName, loginSchema).optional(),
});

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
  access: z.record(kebab, bucketAccessSchema),
});

/** An entry of `managedKeys`: a scoped Scaleway key the operator mints, and the runtime secrets its halves fill. */
export const managedKeySchema = z.strictObject({
  suffix: z.string(),
  label: z.string(),
  appDescription: z.string(),
  policyDescription: z.string(),
  permissionSets: z.array(z.string()),
  prompt: z.strictObject({ message: z.string(), default: z.boolean() }),
  /** Each minted key half's runtime secret, named by its variable. */
  assign: z.strictObject({ accessKey: variable.optional(), secretKey: variable.optional() }),
});

const generalSchema = z.strictObject({
  compute: z.strictObject({ image: z.string() }),
  database: z.strictObject({ nodeType: perMode(z.string()), volumeSizeGb: perMode(z.number()) }),
  assets: z.strictObject({ retentionDays: perMode(z.number()) }),
  schedule: z.strictObject({ everyMinutes: perMode(z.number()) }),
});

/** `cella/infra/description.yml`: the app's services, secrets, stores, keys and general settings. */
export const descriptionSchema = z.strictObject({
  general: generalSchema,
  processIdentityEnv: z.array(variable),
  services: z.record(kebab, serviceSchema),
  runtimeSecrets: z.record(variable, runtimeSecretSchema),
  stores: z.record(z.string(), storeSchema),
  managedKeys: z.record(z.string(), managedKeySchema),
  buckets: z.record(kebab, bucketSchema).optional(),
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
  /** The backend co-hosts every enabled worker in its process. */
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

export type DescribedEngineConfig = z.infer<typeof engineConfigSchema>;
