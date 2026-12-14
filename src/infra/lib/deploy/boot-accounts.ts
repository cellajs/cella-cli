// review status:unreviewed

import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { printable } from '../../../utils/terminal-text';
import { isNotFound, listObjectEtags } from '../scaleway/s3-client';

/**
 * A machine's own account of a boot: the agent uploads it at the end of every boot, healthy or not, to the diagnostics
 * bucket as `boot-diag/<service>-<YYYYMMDDThhmmssZ>-boot.log`, headed by `service=`, `release=` and `boot_rc=` lines.
 */
export const bootAccountsPrefix = 'boot-diag/';

/**
 * A boot account by its key under the prefix, without it; undefined when there is none, or when it was stored before its key: a lost
 * deploy key could have written it.
 */
export async function readBootAccount(s3: Pick<S3Client, 'send'>, bucket: string, key: string): Promise<string | undefined> {
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `${bootAccountsPrefix}${key}` }));
    return storedBeforeItsKey(key, object.LastModified) ? undefined : ((await object.Body?.transformToString()) ?? '');
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/** Reads the boot accounts of an environment's diagnostics bucket: keys under the prefix, without it. */
export interface BootAccountReader {
  list(): Promise<string[]>;
  read(key: string): Promise<string>;
}

/** A reader on the diagnostics bucket, with any key the bucket admits to read: the observer's, or the deploy's in a run. */
export function bucketBootAccountReader(s3: Pick<S3Client, 'send'>, bucket: string): BootAccountReader {
  return {
    async list() {
      return [...(await listObjectEtags(s3, bucket, bootAccountsPrefix)).keys()].map((key) => key.slice(bootAccountsPrefix.length));
    },
    async read(key) {
      const body = await readBootAccount(s3, bucket, key);
      if (body === undefined) throw new Error(`${bootAccountsPrefix}${key} is gone, or was stored before its key`);
      return body;
    },
  };
}

/** A service's boot accounts, newest first. Keys sort by their time stamp. */
export function serviceAccountKeys(keys: readonly string[], service: string): string[] {
  const pattern = new RegExp(`^${RegExp.escape(service)}-[0-9]{8}T[0-9]{6}Z?-boot\\.log$`);
  return keys
    .filter((key) => pattern.test(key))
    .sort()
    .reverse();
}

/**
 * Whether an account was stored over a minute before the time its key names, when the deploy composed the key: no machine of that deploy
 * wrote it, and a lost deploy key could have. False when the key names no time or the bucket gave none.
 */
export function storedBeforeItsKey(key: string, modified: Date | undefined): boolean {
  const [, year, month, day, hour, minute, second] = /-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-boot\.log$/.exec(key) ?? [];
  if (!second || !modified) return false;
  return modified.getTime() < Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`) - 60_000;
}

/** The release an account names on its `release=` line. */
function accountRelease(body: string): string | undefined {
  return /^release=(\S+)$/m.exec(body)?.[1];
}

/** True when the account's boot failed. */
export function accountFailed(body: string): boolean {
  return /^boot_rc=([1-9][0-9]*)$/m.test(body);
}

/** One service's account of a release: the newest one, or none, with the newest account of another release named only. */
export interface ReleaseAccount {
  service: string;
  account?: { key: string; body: string; failed: boolean };
  newestOther?: { key: string; release?: string };
}

const accountsScanned = 8;

/**
 * Each service's newest account of release `sha` (may be abbreviated), reading at most `accountsScanned` of its newest accounts, as keys carry no
 * release. An account of another release is never taken for this one: on a failed switch it reads like this deploy's boot and hides that
 * the new machine never reported. An account that cannot be read is skipped.
 */
export async function releaseAccounts(reader: BootAccountReader, services: readonly string[], sha: string): Promise<ReleaseAccount[]> {
  const keys = await reader.list();
  return Promise.all(
    services.map(async (service) => {
      const found: ReleaseAccount = { service };
      for (const key of serviceAccountKeys(keys, service).slice(0, accountsScanned)) {
        const body = await reader.read(key).catch(() => undefined);
        if (body === undefined) continue;
        const release = accountRelease(body);
        if (release?.startsWith(sha)) {
          found.account = { key, body, failed: accountFailed(body) };
          break;
        }
        found.newestOther ??= { key, release };
      }
      return found;
    }),
  );
}

/** What a person reads first of a failed account: the error the agent wrote, then the end of its log. */
export function accountExcerpt(account: string, lines = 30): string[] {
  const body = printable(account);
  const error = /--- boot error ---\n([\s\S]*?)(?:\n\n|$)/.exec(body)?.[1]?.trim();
  const tail = body.trimEnd().split('\n').slice(-lines);
  return [...(error ? ['boot error:', ...error.split('\n'), ''] : []), ...tail];
}
