// review status:unreviewed

import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { RuntimeEnvEntry, RuntimeSecretDefinition } from '../lib/runtime-secrets';
import type { EnsureSecretsClient } from '../tasks/ensure-secrets';

/** The host's own values in `values.env`: the database's four passwords, which no runtime secret names. */
export const hostValueNames = {
  superuserPassword: 'HOST_DB_SUPERUSER_PASSWORD',
  runtimePassword: 'HOST_DB_RUNTIME_PASSWORD',
  adminPassword: 'HOST_DB_ADMIN_PASSWORD',
  yjsPassword: 'HOST_DB_YJS_PASSWORD',
} as const;

/**
 * The values of the host's values file, keyed by name; an absent file has none. A line is blank, a comment that starts with `#`, or
 * `NAME=value`, the value being the rest of the line without the spaces around it: no quotes are read and no `#` ends it. A name without
 * a value has none.
 * @throws for any other line, a value in quotes and a name that has a value twice, naming the line by its number alone
 */
export function readValues(path: string): Map<string, string> {
  const values = new Map<string, string>();
  if (!existsSync(path)) return values;
  readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .forEach((line, index) => {
      const text = line.trim();
      if (text === '' || text.startsWith('#')) return;
      const [, name, rest = ''] = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(text) ?? [];
      if (name === undefined) throw new Error(`${path}:${index + 1} is no NAME=value line`);
      const value = rest.trim();
      if (value === '') return;
      if (/^(["']).*\1$/.test(value))
        throw new Error(`${path}:${index + 1} gives ${name} a value in quotes, which are read as part of it: remove them`);
      if (values.has(name)) throw new Error(`${path}:${index + 1} gives ${name} a second value: keep one line`);
      values.set(name, value);
    });
  return values;
}

/**
 * Append `NAME=value` lines to the values file, made with mode 0600 when absent. Every line the file holds stays as it is.
 * @throws for a value with a control character, which would end its line or start another
 */
export function appendValues(path: string, entries: ReadonlyMap<string, string>): void {
  for (const [name, value] of entries) {
    if (/\p{Cc}/u.test(value)) throw new Error(`host values: ${name} holds a control character, which one line cannot carry`);
  }
  if (entries.size === 0) return;
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : '';
  // An operator's last line without its newline would run into the first appended one.
  const lead = existing === '' || existing.endsWith('\n') ? '' : '\n';
  const lines = [...entries].map(([name, value]) => `${name}=${value}\n`).join('');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  appendFileSync(path, `${lead}${lines}`, { mode: 0o600 });
}

/**
 * The calls `ensureSecrets` makes, answered from the host's values: a secret is addressed by its `secretName`, its value is kept under its
 * `envVar`. Every secret the definitions name has a container, empty while the values hold nothing for it.
 */
export function valuesSecretClient(
  values: Map<string, string>,
  definitions: readonly RuntimeSecretDefinition[],
): EnsureSecretsClient & { written(): Map<string, string> } {
  const envVars = new Map(definitions.map((definition) => [definition.secretName, definition.envVar]));
  const written = new Map<string, string>();
  const envVarOf = (secretName: string): string => {
    const envVar = envVars.get(secretName);
    if (envVar === undefined) throw new Error(`host values: no runtime secret is named '${secretName}'`);
    return envVar;
  };
  return {
    async getSecretByName(name, path) {
      const envVar = envVars.get(name);
      return envVar === undefined ? undefined : { id: name, name, path, version_count: values.get(envVar) ? 1 : 0 };
    },
    async accessLatestValue(secretId) {
      return values.get(envVarOf(secretId)) ?? '';
    },
    async putSecretValue({ secretId, value }) {
      const envVar = envVarOf(secretId);
      values.set(envVar, value);
      written.set(envVar, value);
    },
    /** The values the calls made, keyed by env var: what the deploy appends to `values.env`. */
    written: () => new Map(written),
  };
}

/** The values `composeMachineEnvs` reads, keyed by secret name, from the host's values keyed by env var. */
export function valuesBySecretName(values: ReadonlyMap<string, string>, entries: readonly RuntimeEnvEntry[]): Map<string, string> {
  const bySecretName = new Map<string, string>();
  for (const { envVar, secretName } of entries) {
    const value = values.get(envVar);
    if (value !== undefined) bySecretName.set(secretName, value);
  }
  return bySecretName;
}

/** The values-file name of the password of the app's login `login`, beside the four of `hostValueNames`. */
export const loginPasswordName = (login: string): string => `HOST_DB_LOGIN_${login.toUpperCase()}_PASSWORD`;

/**
 * Give each of the database's passwords a fresh value when `values` holds none, and return the ones it made: the engine's four and one per
 * app login named in `logins`.
 */
export function ensureHostPasswords(values: Map<string, string>, logins: readonly string[]): Map<string, string> {
  const made = new Map<string, string>();
  for (const name of [...Object.values(hostValueNames), ...logins.map(loginPasswordName)]) {
    if (values.get(name)) continue;
    const password = randomBytes(24).toString('base64url');
    values.set(name, password);
    made.set(name, password);
  }
  return made;
}
