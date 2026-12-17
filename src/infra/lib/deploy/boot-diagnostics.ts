// review:unreviewed

import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { printable } from '../../../utils/terminal-text';
import { isNotFound, listObjectEtags } from '../scaleway/s3-client';

/**
 * A machine's boot diagnostics: the agent uploads them at the end of every boot, healthy or not, to the diagnostics
 * bucket as `boot-diag/<service>-<YYYYMMDDThhmmssZ>-boot.log`, headed by `service=`, `release=` and `boot_rc=` lines.
 */
export const bootDiagnosticsPrefix = 'boot-diag/';

/**
 * A service's boot diagnostics by their key under the prefix, without it; undefined when there are none, or when they were stored before
 * their key: a lost deploy key could have written them.
 */
export async function readBootDiagnostics(s3: Pick<S3Client, 'send'>, bucket: string, key: string): Promise<string | undefined> {
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `${bootDiagnosticsPrefix}${key}` }));
    return storedBeforeItsKey(key, object.LastModified) ? undefined : ((await object.Body?.transformToString()) ?? '');
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/** Reads the boot diagnostics in an environment's diagnostics bucket: keys under the prefix, without it. */
export interface BootDiagnosticsReader {
  list(): Promise<string[]>;
  read(key: string): Promise<string>;
}

/** A reader on the diagnostics bucket, with any key the bucket admits to read: the observer's, or the deploy's in a run. */
export function bucketBootDiagnosticsReader(s3: Pick<S3Client, 'send'>, bucket: string): BootDiagnosticsReader {
  return {
    async list() {
      return [...(await listObjectEtags(s3, bucket, bootDiagnosticsPrefix)).keys()].map((key) => key.slice(bootDiagnosticsPrefix.length));
    },
    async read(key) {
      const body = await readBootDiagnostics(s3, bucket, key);
      if (body === undefined) throw new Error(`${bootDiagnosticsPrefix}${key} is gone, or was stored before its key`);
      return body;
    },
  };
}

/** A service's boot diagnostics keys, newest first. Keys sort by their time stamp. */
export function serviceDiagnosticsKeys(keys: readonly string[], service: string): string[] {
  const pattern = new RegExp(`^${RegExp.escape(service)}-[0-9]{8}T[0-9]{6}Z?-boot\\.log$`);
  return keys
    .filter((key) => pattern.test(key))
    .sort()
    .reverse();
}

/**
 * Whether boot diagnostics were stored over a minute before the time their key names, when the deploy composed the key: no machine of that
 * deploy wrote them, and a lost deploy key could have. False when the key names no time or the bucket gave none.
 */
function storedBeforeItsKey(key: string, modified: Date | undefined): boolean {
  const [, year, month, day, hour, minute, second] = /-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-boot\.log$/.exec(key) ?? [];
  if (!second || !modified) return false;
  return modified.getTime() < Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`) - 60_000;
}

/** The release boot diagnostics name on their `release=` line. */
function diagnosticsRelease(body: string): string | undefined {
  return /^release=(\S+)$/m.exec(body)?.[1];
}

/** True when the boot the diagnostics tell of failed. */
export function bootFailed(body: string): boolean {
  return /^boot_rc=([1-9][0-9]*)$/m.test(body);
}

/** One service's boot diagnostics of a release: the newest, or none, with the newest of another release named only. */
interface ReleaseDiagnostics {
  service: string;
  diagnostics?: { key: string; body: string; failed: boolean };
  newestOther?: { key: string; release?: string };
}

const diagnosticsScanned = 8;

/**
 * Each service's newest boot diagnostics of release `sha` (may be abbreviated), reading at most `diagnosticsScanned` of its newest, as keys
 * carry no release. Boot diagnostics of another release are never taken for this one: on a failed switch they read like this deploy's boot
 * and hide that the new machine never reported. Diagnostics that cannot be read are skipped.
 */
export async function releaseDiagnostics(reader: BootDiagnosticsReader, services: readonly string[], sha: string): Promise<ReleaseDiagnostics[]> {
  const keys = await reader.list();
  return Promise.all(
    services.map(async (service) => {
      const found: ReleaseDiagnostics = { service };
      for (const key of serviceDiagnosticsKeys(keys, service).slice(0, diagnosticsScanned)) {
        const body = await reader.read(key).catch(() => undefined);
        if (body === undefined) continue;
        const release = diagnosticsRelease(body);
        if (release?.startsWith(sha)) {
          found.diagnostics = { key, body, failed: bootFailed(body) };
          break;
        }
        found.newestOther ??= { key, release };
      }
      return found;
    }),
  );
}

/** What a person reads first of a failed boot's diagnostics: the error the agent wrote, then the end of its log. */
export function diagnosticsExcerpt(diagnostics: string, lines = 30): string[] {
  const body = printable(diagnostics);
  const error = /--- boot error ---\n([\s\S]*?)(?:\n\n|$)/.exec(body)?.[1]?.trim();
  const tail = body.trimEnd().split('\n').slice(-lines);
  return [...(error ? ['boot error:', ...error.split('\n'), ''] : []), ...tail];
}
