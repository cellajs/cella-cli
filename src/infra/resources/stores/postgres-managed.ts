// review status:unreviewed

import type { DatabaseConfig } from '../../lib/description/schema';
import { secretIdOf, storedNameOf } from '../../lib/runtime-secrets-config';
import { type DatabaseLogin, postgresRoleNames, type StoreSecretContribution } from '../../lib/stores';

/** Pulumi resource name of the managed PostgreSQL instance, which the database exposure actions address by URN. */
export const dbInstanceResource = 'main-postgres';

/** The secret that carries the database's CA certificate, base64 of its PEM text. */
export const databaseSslCaSecretName = 'database-ssl-ca';

/**
 * The runtime secrets of the managed PostgreSQL, each for the services that read it: the runtime, admin, cdc and yjs connection strings,
 * the instance CA, and one per login of the app's own. Its roles are fixed: `admin` has REPLICATION and owns the RLS tables (Scaleway
 * grants no BYPASSRLS), `runtime` and `yjs` are RLS-subject, and `cdc` connects as the admin role for the replication slot. Pure: CLI
 * tasks import it.
 */
export function databaseSecrets(config: DatabaseConfig): StoreSecretContribution[] {
  const consumers = config.secretConsumers;
  const contributions: StoreSecretContribution[] = [
    {
      id: 'databaseUrlRuntime',
      secretName: 'database-url-runtime',
      envVar: 'DATABASE_URL',
      description: 'PostgreSQL runtime_role connection string (backend API, subject to RLS)',
      required: true,
      valueSource: 'engine',
      services: consumers.runtime,
      database: { login: postgresRoleNames.runtime },
    },
    {
      id: 'databaseUrlAdmin',
      secretName: 'database-url-admin',
      envVar: 'DATABASE_ADMIN_URL',
      description: 'PostgreSQL admin_role connection string (migrations, seeds, owner of the RLS tables)',
      required: true,
      valueSource: 'engine',
      services: consumers.admin,
      database: { login: postgresRoleNames.admin },
    },
    {
      id: 'databaseUrlCdc',
      secretName: 'database-url-cdc',
      envVar: 'DATABASE_CDC_URL',
      description: 'PostgreSQL CDC worker connection string (admin_role with replication access)',
      required: true,
      valueSource: 'engine',
      services: consumers.cdc,
      database: { login: postgresRoleNames.admin },
    },
    {
      id: 'databaseUrlYjs',
      secretName: 'database-url-yjs',
      envVar: 'DATABASE_YJS_URL',
      description: 'PostgreSQL yjs_role connection string (the Yjs relay, subject to RLS)',
      required: true,
      valueSource: 'engine',
      services: consumers.yjs,
      database: { login: postgresRoleNames.yjs },
    },
    {
      id: 'databaseSslCa',
      secretName: databaseSslCaSecretName,
      envVar: 'DATABASE_SSL_CA',
      description:
        'base64-encoded PEM CA cert of the Scaleway RDB instance, used by services to verify the PostgreSQL TLS connection (derived by pulumi from the database instance; base64 keeps the multi-line PEM deliverable through the line-based .env.runtime)',
      required: true,
      valueSource: 'engine',
      services: consumers.ca,
    },
    ...Object.entries(config.logins ?? {}).map(([name, login]) => ({
      id: secretIdOf(login.variable),
      secretName: storedNameOf(login.variable),
      envVar: login.variable,
      description: `PostgreSQL ${name} connection string (a login of the app's own, level ${login.level})`,
      required: true,
      valueSource: 'engine' as const,
      services: login.services,
      database: { login: name },
    })),
  ];
  // A secret no service reads fails validateRuntimeSecrets, so an app without a cdc or yjs service passes `cdc: []` or `yjs: []`.
  return contributions.filter((contribution) => contribution.services.length > 0);
}

/** The app's own logins on the database, which ensure-database makes after the engine's. */
export function appDatabaseLogins(config: DatabaseConfig): DatabaseLogin[] {
  return Object.entries(config.logins ?? {}).map(([name, { level }]) => ({ name, level, key: name.replaceAll('_', '-'), isAdmin: false }));
}
