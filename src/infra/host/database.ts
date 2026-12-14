// review status:unreviewed

import type { LoginLevel } from '../lib/description/schema';
import { formatPostgresUrl } from '../lib/postgres-url';
import type { RuntimeSecretDefinition } from '../lib/runtime-secrets';
import { postgresRoleNames as roleNames } from '../lib/stores';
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
  /** The app's own logins, each with its password from the values file. */
  logins: readonly { name: string; level: LoginLevel; password: string }[];
}

/** @throws when a value holds a character outside `[A-Za-z0-9_-]`: it goes into an SQL literal or an env file's line as written */
export function sqlLiteralSafe(name: string, value: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error(`host database: the ${name} holds a character outside [A-Za-z0-9_-]`);
  return value;
}

/**
 * The SQL that creates the engine's three login roles, the app's logins and the database when absent, and sets the roles' passwords.
 * An app's login takes CONNECT on the database, and CREATE as well at level `all`: its table rights are the app's migrations'.
 * Idempotent: it runs through `psql` as the superuser on every deploy.
 * @throws when a password, a login's name or the database name holds a character outside `[A-Za-z0-9_-]`
 */
export function databaseSetupSql(opts: DatabaseSetup): string {
  const database = sqlLiteralSafe('database name', opts.database);
  const runtime = sqlLiteralSafe('runtime password', opts.runtimePassword);
  const admin = sqlLiteralSafe('admin password', opts.adminPassword);
  const yjs = sqlLiteralSafe('yjs password', opts.yjsPassword);
  const logins = opts.logins.map(({ name, level, password }) => ({
    name: sqlLiteralSafe('login name', name),
    level,
    password: sqlLiteralSafe(`${name} password`, password),
  }));
  return [
    'DO $$ BEGIN',
    `  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${roleNames.runtime}') THEN CREATE ROLE ${roleNames.runtime} LOGIN; END IF;`,
    `  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${roleNames.admin}') THEN CREATE ROLE ${roleNames.admin} LOGIN REPLICATION; END IF;`,
    `  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${roleNames.yjs}') THEN CREATE ROLE ${roleNames.yjs} LOGIN; END IF;`,
    ...logins.map(({ name }) => `  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${name}') THEN CREATE ROLE ${name} LOGIN; END IF;`),
    'END $$;',
    `ALTER ROLE ${roleNames.runtime} PASSWORD '${runtime}';`,
    `ALTER ROLE ${roleNames.admin} PASSWORD '${admin}';`,
    `ALTER ROLE ${roleNames.yjs} PASSWORD '${yjs}';`,
    ...logins.map(({ name, password }) => `ALTER ROLE ${name} PASSWORD '${password}';`),
    `SELECT 'CREATE DATABASE "${database}" OWNER ${roleNames.admin}' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${database}') \\gexec`,
    ...logins.flatMap(({ name, level }) => [
      `GRANT CONNECT ON DATABASE "${database}" TO ${name};`,
      ...(level === 'all' ? [`GRANT CREATE ON DATABASE "${database}" TO ${name};`] : []),
    ]),
    '',
  ].join('\n');
}

/**
 * The values the host's database supplies, keyed by secret name: each login's connection string, and the certificate as base64 of its PEM
 * text, which keeps it on one line of an env file.
 * @param opts.certificate the PEM text `dbTlsScript` prints
 * @throws when a definition names a login the setup holds no password for
 */
export function databaseValues(definitions: readonly RuntimeSecretDefinition[], opts: DatabaseSetup & { certificate: string }): Map<string, string> {
  const passwords = new Map<string, string>([
    [roleNames.runtime, opts.runtimePassword],
    [roleNames.admin, opts.adminPassword],
    [roleNames.yjs, opts.yjsPassword],
    ...opts.logins.map(({ name, password }) => [name, password] as const),
  ]);
  const values = new Map<string, string>();
  for (const definition of definitions) {
    const login = definition.database?.login;
    if (login) {
      const password = passwords.get(login);
      if (password === undefined)
        throw new Error(`host database: ${definition.secretName} names the login '${login}', which the setup has no password for`);
      values.set(definition.secretName, formatPostgresUrl(login, password, dbHost, dbPort, opts.database));
    } else if (definition.secretName === databaseSslCaSecretName) values.set(definition.secretName, Buffer.from(opts.certificate).toString('base64'));
  }
  return values;
}
