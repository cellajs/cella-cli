// review:unreviewed

import type { ServiceName } from './description/schema';

type RuntimeSecretValueSource = 'engine' | 'operator';
type RuntimeSecretGeneration = 'manual' | 'random';

/** One runtime secret as `runtimeSecrets` of `cella/infra/description.yml` resolves it, keyed by its id; `RuntimeSecretDefinition` (lib/runtime-secrets.ts) is the flattened shape. */
export interface RuntimeSecretConfig {
  /** Scaleway Secret Manager container name (kebab-case). */
  secretName: string;
  /** Human-readable purpose, surfaced in tooling and the container description. */
  description: string;
  /** Environment variable the consuming service reads the value as. */
  envVar: string;
  /** Whether deploy/health gating treats the value's absence as fatal. */
  required: boolean;
  /** `'engine'` = the engine makes the value (generated, derived, a database's connection string, a store's output); `'operator'` = the operator sets it. */
  valueSource: RuntimeSecretValueSource;
  /** `'random'` = Pulumi RandomPassword; `'manual'` = derived/hand-supplied. */
  generation: RuntimeSecretGeneration;
  /** Services that receive the secret in their machine's `.env.runtime`, which the deploy composes from the runtime folder. */
  services: readonly ServiceName[];
  /** The row of `env` an operator value is listed in, with every value that names the same one. Unset, the value is its own row. */
  group?: string;
  /** False for an operator value that is no secret, which `env` shows as it is typed. A value the engine makes counts as secret. */
  secret: boolean;
  /** A pulumi-owned value computed from another pulumi-owned secret's value (a public key from its private key), so the two change together. */
  derivedFrom?: RuntimeSecretDerivation;
  /**
   * A generated value `rotate-secrets` may replace: one that protects no stored data (a signing key, a secret two services share). A key that
   * encrypts or hashes stored data is left out: a new value would leave that data unreadable or unmatched. A value derived from a rotatable
   * one follows it. `'list'` marks a comma-separated list of keys, whose first entry encrypts and every entry decrypts: `rotate-secrets`
   * leaves it, and `rotate-data-keys` replaces its key one step a run (tasks/rotate-key-list.ts).
   */
  rotatable?: boolean | 'list';
}

/** A runtime-secret id, a plain string: store contributions register ids outside the app-config key union. Load-time validation rejects duplicates. */
export type RuntimeSecretId = string;

/** A runtime secret definition: registry data plus the id it is addressed by. */
export interface RuntimeSecretDefinition extends Omit<RuntimeSecretConfig, 'services'> {
  id: RuntimeSecretId;
  /** Consuming services; store contributions are runtime-validated against the registry. */
  services: readonly string[];
  /** A database connection string the operator task ensure-database assembles for the login of this SQL role name. */
  database?: { login: string };
  /** A value of an app bucket: its path, which the program writes, or with `key` a half of an access's key, which `iam` writes. */
  bucket?: { id: string; key?: { access: string; half: 'accessKey' | 'secretKey' } };
}

/** `COOKIE_SECRET` gives `cookieSecret`: the id code addresses a runtime secret by. */
export const secretIdOf = (variable: string): string => variable.toLowerCase().replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase());

/** The stored name a runtime secret takes when it states none: the variable in kebab-case. */
export const storedNameOf = (variable: string): string => variable.toLowerCase().replaceAll('_', '-');

/** How a derived secret's value follows its source: the source secret's id and a pure function of the source value. */
interface RuntimeSecretDerivation {
  secretId: string;
  /** The `'<path>#<export>'` of the app's function `derive` calls. */
  reference: string;
  /** Imports the referenced function on its first call. */
  derive: (sourceValue: string) => string | Promise<string>;
}

/**
 * The uploads key's two halves, which `iam` and `rotate-keys` write into the runtime folder: the key of the uploads application,
 * which a service with `s3Access` signs uploads and presigned URLs with. Its consumers are those services.
 */
export const uploadsKeySecrets = [
  { secretName: 'uploads-access-key', envVar: 'S3_ACCESS_KEY_ID', half: 'accessKey' },
  { secretName: 'uploads-secret-key', envVar: 'S3_ACCESS_KEY_SECRET', half: 'secretKey' },
] as const;
