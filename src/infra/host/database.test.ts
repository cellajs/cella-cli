// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { databaseSetupSql } from './database';

const setup = {
  database: 'app_staging',
  runtimePassword: 'r-1',
  adminPassword: 'a_2',
  yjsPassword: 'y-3',
  logins: [{ name: 'telemetry_writer', level: 'all', password: 't-4' }] as const,
};

describe('databaseSetupSql', () => {
  it.each([
    ['a quote in a password', { runtimePassword: "x'; DROP ROLE admin_role; --" }],
    ['a psql command in a password', { adminPassword: 'x\n\\! id' }],
    ['a quote in the database name', { database: 'app" OWNER postgres; --' }],
    ['a quote in a login password', { logins: [{ name: 'telemetry_writer', level: 'readonly', password: "x'; --" }] as const }],
  ])('refuses %s, which would leave its SQL literal', (_, changed) => {
    expect(() => databaseSetupSql({ ...setup, ...changed })).toThrow('[A-Za-z0-9_-]');
  });
});
