// review status:unreviewed

import type * as pulumi from '@pulumi/pulumi';
import type { RuntimeSecretConfig } from './runtime-secrets-config';

/** A store's provisioned outputs, keyed by a store-defined name (`connectionStringRuntime`, `host`, `caCertificate`). These become stack outputs. */
export type StoreOutputs = Record<string, pulumi.Output<string>>;

/** One store's provisioning result: output values plus the runtime-secret values it supplies, keyed by runtime-secret id. */
export interface ProvisionedStore {
  outputs: StoreOutputs;
  /** Runtime-secret id to value. Keys match the ids of the description's `runtimeSecrets` or of this store's `secrets()`. The engine merges these across stores. */
  secretValues: Record<string, pulumi.Input<string>>;
}

/** One runtime-secret a store declares. An `'engine'` value comes from {@link ProvisionedStore.secretValues} or, for a `database` entry, from the operator task ensure-database; an `'operator'` one is filled through the CLI. */
export interface StoreSecretContribution extends Pick<RuntimeSecretConfig, 'secretName' | 'envVar' | 'description' | 'required' | 'valueSource'> {
  /** Runtime-secret id (the key other layers address the secret by). */
  id: string;
  /** Services that receive the secret in their machine's `.env.runtime`. */
  services: readonly string[];
  /** A connection string the operator task ensure-database assembles for the login of this SQL role name, never the program. */
  database?: { login: string };
}

/**
 * The database roles whose passwords the operator task keeps: `admin` owns the tables and replicates, `runtime` serves requests under RLS,
 * and `yjs` is the Yjs relay's, under RLS on the relay's tables.
 */
export const databaseRoles = ['admin', 'runtime', 'yjs'] as const;
export type DatabaseRole = (typeof databaseRoles)[number];

/** The PostgreSQL roles the engine provisions; the names are also the SQL role names the migrations reference. */
export const postgresRoleNames = { admin: 'admin_role', runtime: 'runtime_role', yjs: 'yjs_role' } as const satisfies Record<DatabaseRole, string>;

/** The provider's levels a login takes on the app database. Scaleway also reads back `custom` and `none`, which no login is given. */
export const loginLevels = ['readonly', 'readwrite', 'all'] as const;
export type LoginLevel = (typeof loginLevels)[number];

/** A login the operator task ensure-database makes on the app database: the engine's three, then each one a store declares for the app. */
export interface DatabaseLogin {
  /** The SQL role name, which its connection string names. */
  name: string;
  level: LoginLevel;
  /** The engine folder keeps its password as `db-password-<key>`. */
  key: string;
  /** A Scaleway admin creates databases and users: the migrating login alone. */
  isAdmin: boolean;
}

/** Engine facilities injected into `provision()`. Stores take the Pulumi toolchain as arguments and keep module scope free of Pulumi imports, so CLI tasks can import the store registry without building a resource graph. */
export interface ProvisionContext {
  pulumi: typeof import('@pulumi/pulumi');
  scaleway: typeof import('@pulumiverse/scaleway');
  /** Resource naming helpers (slug-prefixed names, the derived db identifier). */
  naming: { resource: (name: string) => string; dbName: string };
  region: string;
  zone: string;
  /** Days a managed store keeps its automatic backups: `appConfig.retention.backupDays`. */
  backupDays: number;
  /** The database size from `general.database` of `cella/infra/description.yml`, resolved for the environment, which managed stores consume. */
  sizing: { dbNodeType: string; dbVolumeSize: number };
  /** The deployment's private network, where managed stores expose endpoints. */
  privateNetworkId: pulumi.Input<string>;
}

/**
 * A store plugin instance: the stateful peer of a service, produced by a factory such as `postgresManaged(config)`. A store is a managed cloud
 * resource on the deployment's private network; on-machine state is out of scope, as every deploy replaces the machines. A kind names its own
 * Pulumi resources and runtime secrets, so it registers once.
 * `provision` has side effects in the Pulumi program, so the engine calls it exactly once per registered store.
 */
export interface StoreProvisioner {
  /** Plugin discriminator, e.g. `'postgres-managed'`. */
  readonly kind: string;
  /** The factory's own config, which the applied description holds: a change to it owes an apply. Plain data; no secret value. */
  readonly settings?: object;
  /** Create the store's cloud resources and return their outputs and the values of the `'engine'` secrets it supplies. Called once by `resources/stores`; a rerun duplicates Pulumi resources. */
  provision(ctx: ProvisionContext): ProvisionedStore;
  /** Runtime-secret declarations this store owns, merged ahead of the description's `runtimeSecrets`. Must be pure with no Pulumi access: it runs in CLI tasks too. */
  secrets?(): StoreSecretContribution[];
  /** The app's own logins on this store's database, which ensure-database makes after the engine's. Pure, as `secrets()` is. */
  logins?(): DatabaseLogin[];
}
