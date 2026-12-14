// review status:unreviewed

import { machineRoles } from '../machine-roles';
import { deriveInfra } from '../naming';
import type { KeyPair } from '../scaleway/operator-identity';
import { makeS3Client, stateKeyOf } from '../scaleway/s3-client';
import { makeControlClient, type S3Like } from '../stack/control-store';
import type { StackContext } from '../stack/stack-context';
import { pc } from '../utils/cli-output';
import { accountExcerpt, bootAccountsPrefix } from './boot-accounts';
import { readLiveRecord } from './live-record';
import type { RunBootAccount } from './run-record';
import { bucketRunStore, type RunStore } from './run-store';

/** The environment's boot-diagnostics bucket on one key: its runs, and its other objects through the control client. */
export interface BootDiag {
  store: RunStore;
  control: S3Like;
  bucket: string;
}

/** The boot-diagnostics bucket of the environment, on a key the bucket admits: the observer's for reading, the operator's for both. */
export async function bootDiagOn(context: Pick<StackContext, 'appConfig' | 'projectId'>, key: KeyPair): Promise<BootDiag> {
  const state = stateKeyOf(key, context.projectId);
  const { naming } = deriveInfra(context.appConfig);
  const [s3, control] = await Promise.all([
    makeS3Client(context.appConfig.s3.region, state.accessKey, state.secretKey),
    makeControlClient(context.appConfig.s3.region, state.accessKey, state.secretKey),
  ]);
  return { store: bucketRunStore(s3, naming.bootDiagBucket), control, bucket: naming.bootDiagBucket };
}

/** The commit the environment runs: the primary role's in the live record, none before the first deploy. */
export async function liveCommit(context: Pick<StackContext, 'appConfig' | 'environment'>, diag: BootDiag): Promise<string | undefined> {
  const primary = machineRoles(context.appConfig).find((role) => role.primary);
  if (!primary) return undefined;
  const { record } = await readLiveRecord(diag.control, diag.bucket, context.environment);
  return record.roles[primary.role]?.commit;
}

/**
 * A failed machine's boot account as a run's report prints it: a header naming the account, then its error and the end of its log.
 * @param maxLines how many lines of the log's end, `accountExcerpt`'s default when left out
 */
export async function failedAccountLines(
  store: Pick<RunStore, 'readBootAccount'>,
  entry: RunBootAccount & { key: string },
  maxLines?: number,
): Promise<string[]> {
  const body = await store.readBootAccount(entry.key).catch(() => undefined);
  const lines = body ? accountExcerpt(body, maxLines) : ['(the account has expired or cannot be read)'];
  return [pc.dim(`  ${entry.service}: boot failed (${bootAccountsPrefix}${entry.key})`), ...lines.map((line) => `  ${line}`)];
}
