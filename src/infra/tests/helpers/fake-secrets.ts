// review status:unreviewed

import { randomBytes } from 'node:crypto';
import type { EnsureDatabaseSecrets } from '../../tasks/ensure-database';

/**
 * A database URL whose password a test proves never leaves the process. Built at run time: a literal here reads as a
 * leaked password to secret scanners.
 */
export function leakableDsn(): { password: string; dsn: string } {
  const password = ['pg', 'pw', randomBytes(5).toString('hex')].join('-');
  return { password, dsn: `postgresql://app:${password}@10.0.0.5:5432/app?sslmode=require` };
}

/** Secret Manager as a fake: `path + name` → the value its latest version holds (undefined for an empty container); writes are recorded. */
export function fakeSecretStore(store: Record<string, string | undefined>) {
  const writes: Record<string, string> = {};
  const client: EnsureDatabaseSecrets = {
    getSecretByName: async (name, path) =>
      `${path}${name}` in store ? { id: `${path}${name}`, name, path, version_count: store[`${path}${name}`] === undefined ? 0 : 1 } : undefined,
    accessLatestValue: async (id) => store[id] ?? '',
    ensureSecret: async (input) => {
      store[`${input.path}${input.name}`] = undefined;
      return { id: `${input.path}${input.name}`, name: input.name, path: input.path };
    },
    putSecretValue: async (input) => {
      writes[input.secretId] = input.value;
      store[input.secretId] = input.value;
      return { revision: 1, secret_id: input.secretId };
    },
  };
  return { client, writes };
}
