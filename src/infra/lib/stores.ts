// review status:unreviewed

import type { LoginLevel } from './description/schema';
import type { RuntimeSecretConfig } from './runtime-secrets-config';

/** One runtime secret the database declares. An `'engine'` value comes from the program (resources/database.ts) or, for a `database` entry, from the operator task ensure-database. */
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

/** A login the operator task ensure-database makes on the app database: the engine's three, then each one the description declares for the app. */
export interface DatabaseLogin {
  /** The SQL role name, which its connection string names. */
  name: string;
  level: LoginLevel;
  /** The engine folder keeps its password as `db-password-<key>`. */
  key: string;
  /** A Scaleway admin creates databases and users: the migrating login alone. */
  isAdmin: boolean;
}
