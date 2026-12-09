import { type DatabaseRole, databaseRoles } from '../stores';
import type { RdbPermission } from './scaleway-rdb';

/** The PostgreSQL roles the engine provisions; the names are also the SQL role names the migrations reference. */
export const postgresRoleNames = { admin: 'admin_role', runtime: 'runtime_role', yjs: 'yjs_role' } as const satisfies Record<DatabaseRole, string>;

/**
 * The level each role takes on the app database. Scaleway's `all` lets a role create schemas and tables, which only the migrating role
 * does. `readonly` is the least level a role connects with: the migrations take its table rights back and grant each role its own.
 */
export const databaseRoleLevels = { admin: 'all', runtime: 'readonly', yjs: 'readonly' } as const satisfies Record<DatabaseRole, RdbPermission>;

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
export function expectedDbPrivileges(dbName: string): ExpectedDbPrivilege[] {
  return databaseRoles.map((role) => ({
    user: postgresRoleNames[role],
    database: dbName,
    level: databaseRoleLevels[role],
    acceptable: [databaseRoleLevels[role], 'custom'],
  }));
}
