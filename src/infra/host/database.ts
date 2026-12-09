import { formatPostgresUrl } from '../lib/postgres-url';
import type { RuntimeSecretDefinition } from '../lib/runtime-secrets';
import { postgresRoleNames as roleNames } from '../lib/scaleway/db-privileges';
import type { DatabaseRole } from '../lib/stores';
import { databaseSslCaSecretName } from '../resources/stores/postgres-managed';

/** By digest, as a tag moves. A bump takes the index digest `docker buildx imagetools inspect postgres:<version>` prints. */
export const postgresImage = 'postgres:17.11@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9';
/** The database's host name on the Compose network, which its certificate names. */
export const dbHost = 'db';
/** The database's port on the Compose network. */
export const dbPort = 5432;

/**
 * A POSIX `sh` script, run as root in a one-off container of the database service before its first start: makes the server's key and
 * self-signed certificate when the key is absent, then prints the certificate, and nothing else, to stdout. The certificate is its own
 * authority: clients take it as `DATABASE_SSL_CA` and verify the name `db`.
 */
export const dbTlsScript = [
  'set -eu',
  'if [ ! -f /tls/server.key ]; then',
  `  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=${dbHost} -addext subjectAltName=DNS:${dbHost} -keyout /tls/server.key -out /tls/server.crt 1>&2`,
  '  chown postgres:postgres /tls/server.key /tls/server.crt',
  '  chmod 600 /tls/server.key',
  'fi',
  'cat /tls/server.crt',
  '',
].join('\n');

interface DatabaseSetup {
  database: string;
  runtimePassword: string;
  adminPassword: string;
  yjsPassword: string;
}

/** @throws when a value holds a character outside `[A-Za-z0-9_-]`: it goes into an SQL literal or an env file's line as written */
export function sqlLiteralSafe(name: string, value: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error(`host database: the ${name} holds a character outside [A-Za-z0-9_-]`);
  return value;
}

/**
 * The SQL that creates the three login roles and the database when absent and sets the roles' passwords. Idempotent: it runs through
 * `psql` as the superuser on every deploy.
 * @throws when a password or the database name holds a character outside `[A-Za-z0-9_-]`
 */
export function databaseSetupSql(opts: DatabaseSetup): string {
  const database = sqlLiteralSafe('database name', opts.database);
  const runtime = sqlLiteralSafe('runtime password', opts.runtimePassword);
  const admin = sqlLiteralSafe('admin password', opts.adminPassword);
  const yjs = sqlLiteralSafe('yjs password', opts.yjsPassword);
  return [
    'DO $$ BEGIN',
    `  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${roleNames.runtime}') THEN CREATE ROLE ${roleNames.runtime} LOGIN; END IF;`,
    `  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${roleNames.admin}') THEN CREATE ROLE ${roleNames.admin} LOGIN REPLICATION; END IF;`,
    `  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${roleNames.yjs}') THEN CREATE ROLE ${roleNames.yjs} LOGIN; END IF;`,
    'END $$;',
    `ALTER ROLE ${roleNames.runtime} PASSWORD '${runtime}';`,
    `ALTER ROLE ${roleNames.admin} PASSWORD '${admin}';`,
    `ALTER ROLE ${roleNames.yjs} PASSWORD '${yjs}';`,
    `SELECT 'CREATE DATABASE "${database}" OWNER ${roleNames.admin}' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${database}') \\gexec`,
    '',
  ].join('\n');
}

/**
 * The values the host's database supplies, keyed by secret name: each role's connection string, and the certificate as base64 of its PEM
 * text, which keeps it on one line of an env file.
 * @param opts.certificate the PEM text `dbTlsScript` prints
 */
export function databaseValues(definitions: readonly RuntimeSecretDefinition[], opts: DatabaseSetup & { certificate: string }): Map<string, string> {
  const passwords: Record<DatabaseRole, string> = { runtime: opts.runtimePassword, admin: opts.adminPassword, yjs: opts.yjsPassword };
  const values = new Map<string, string>();
  for (const definition of definitions) {
    const role = definition.database?.role;
    if (role) values.set(definition.secretName, formatPostgresUrl(roleNames[role], passwords[role], dbHost, dbPort, opts.database));
    else if (definition.secretName === databaseSslCaSecretName) values.set(definition.secretName, Buffer.from(opts.certificate).toString('base64'));
  }
  return values;
}
