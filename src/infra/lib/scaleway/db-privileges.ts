// review status:unreviewed

import { appDatabaseLogins } from '../../resources/stores/postgres-managed';
import { databaseConfig } from '../description';
import { type DatabaseLogin, type DatabaseRole, databaseRoles, postgresRoleNames } from '../stores';
import type { RdbPermission } from './scaleway-rdb';

/**
 * The level each role takes on the app database. Scaleway's `all` lets a role create schemas and tables, which only the migrating role
 * does. `readonly` is the least level a role connects with: the migrations take its table rights back and grant each role its own.
 */
const databaseRoleLevels = { admin: 'all', runtime: 'readonly', yjs: 'readonly' } as const satisfies Record<DatabaseRole, RdbPermission>;

/** The engine's three logins, the admin first. */
export const engineLogins: readonly DatabaseLogin[] = databaseRoles.map((role) => ({
  name: postgresRoleNames[role],
  level: databaseRoleLevels[role],
  key: role,
  isAdmin: role === 'admin',
}));

/** The logins the description declares for the app. */
export function appLogins(): DatabaseLogin[] {
  return appDatabaseLogins(databaseConfig);
}

/** Every login ensure-database makes: the engine's, then the app's. */
export function databaseLogins(): DatabaseLogin[] {
  return [...engineLogins, ...appLogins()];
}

export interface ExpectedDbPrivilege {
  user: string;
  database: string;
  /** The level ensure-database and a reset grant. */
  level: RdbPermission;
  /**
   * Permissions Scaleway may read back for a healthy grant: the level as granted, and `custom` once an object was added to the database
   * after the grant or a migration granted on one table. `custom` reads the same for a role that holds more than its level.
   */
  acceptable: readonly string[];
}

/** The database privileges the operator task ensure-database grants (tasks/ensure-database.ts), in a form a live check can compare against. */
export function expectedDbPrivileges(dbName: string, logins: readonly DatabaseLogin[] = databaseLogins()): ExpectedDbPrivilege[] {
  return logins.map((login) => ({ user: login.name, database: dbName, level: login.level, acceptable: [login.level, 'custom'] }));
}
