import { describe, expect, it } from 'vitest';
import { databaseSetupSql } from './database';

const setup = { database: 'app_staging', runtimePassword: 'r-1', adminPassword: 'a_2', yjsPassword: 'y-3' };

describe('databaseSetupSql', () => {
  it.each([
    ['a quote in a password', { runtimePassword: "x'; DROP ROLE admin_role; --" }],
    ['a psql command in a password', { adminPassword: 'x\n\\! id' }],
    ['a quote in the database name', { database: 'app" OWNER postgres; --' }],
  ])('refuses %s, which would leave its SQL literal', (_, changed) => {
    expect(() => databaseSetupSql({ ...setup, ...changed })).toThrow('[A-Za-z0-9_-]');
  });
});
