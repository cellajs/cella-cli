// review status:unreviewed

import type { RunConfig } from '../lib/deploy/run-config';
import { getUserData, setUserData } from '../lib/scaleway/machines';
import { withoutLinks } from '../lib/scaleway/presign';
import { isNotFound } from '../lib/scaleway/s3-client';
import { errorMessage } from '../lib/utils/errors';
import { sleep } from '../lib/utils/sleep';
import type { MachineEnv } from './compose-env';

/** A machine a deploy made, by its role; `kept` when a failed stop-first switch left it, as a late boot may still serve. */
export interface MadeMachine {
  role: string;
  machine: string;
  kept?: boolean;
}

/** What clearing a release's links does outside this module, so a test passes its own. */
export interface ClearLinksEffects {
  /** True once the machine's boot account is in the bucket. */
  accountArrived(key: string): Promise<boolean>;
  userData(serverId: string): Promise<string>;
  setUserData(serverId: string, text: string): Promise<void>;
  /** Delete the env file with its version, so no copy of the machine's values stays in the bucket. */
  deleteEnv(env: MachineEnv): Promise<void>;
  sleep(ms: number): Promise<void>;
  log(message: string): void;
}

/**
 * Take the links out of each new machine's cloud-init once its boot account arrived, and delete every env file of the run: the machine
 * fetched what it needs, and the metadata service then serves its plan and manifest and nothing that fetches or writes. With `waitMs` 0, as
 * at the end of a run, it waits for no account. A kept machine keeps both, as its boot may still fetch them: its links end within minutes
 * and its env file goes by the bucket's rule within a day. A machine that is gone, a user data that cannot be read, an env file already
 * deleted is said and passed over. Returns the roles cleared.
 */
export async function clearMachineLinks(
  envs: readonly MachineEnv[],
  machines: readonly MadeMachine[],
  fx: ClearLinksEffects,
  opts: { waitMs: number; pollMs?: number },
): Promise<string[]> {
  const cleared: string[] = [];
  const deadline = Date.now() + opts.waitMs;
  for (const env of envs) {
    if (machines.some((entry) => entry.role === env.service && entry.kept)) {
      fx.log(`[links] ${env.service}: its machine was kept for its boot, so its links and ${env.env} stay until they end`);
      continue;
    }
    const made = machines.filter((entry) => entry.role === env.service);
    while (made.length > 0 && opts.waitMs > 0 && Date.now() < deadline && !(await fx.accountArrived(env.bootAccount).catch(() => false))) {
      await fx.sleep(opts.pollMs ?? 5_000);
    }
    for (const { machine } of made) {
      try {
        const text = await fx.userData(machine);
        const stripped = withoutLinks(text);
        if (stripped !== text) await fx.setUserData(machine, stripped);
      } catch (error) {
        fx.log(`[links] ${env.service}: the user data of ${machine} kept its links (${errorMessage(error)}); they end by themselves`);
      }
    }
    await fx.deleteEnv(env).catch((error) => fx.log(`[links] ${env.service}: ${env.env} stays until the bucket's rule (${errorMessage(error)})`));
    cleared.push(env.service);
  }
  return cleared;
}

/**
 * The deploy's step after the switches, and its last act: the links off the machines the switches made, and the env objects the compose step
 * wrote deleted. With `wait` false, at the end of a run, a machine that never reported loses its links all the same.
 */
export async function takeLinksOff(
  run: RunConfig,
  { envs, machines, wait }: { envs: readonly MachineEnv[]; machines: readonly MadeMachine[]; wait: boolean },
): Promise<void> {
  const { DeleteObjectCommand, HeadObjectCommand } = await import('@aws-sdk/client-s3');
  const bucket = run.naming.bootDiagBucket;
  const auth = { secretKey: run.key.secretKey };
  await clearMachineLinks(
    envs,
    machines,
    {
      accountArrived: (key) =>
        run.s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key })).then(
          () => true,
          () => false,
        ),
      userData: (serverId) => getUserData(auth, run.zone, serverId, 'cloud-init'),
      setUserData: (serverId, text) => setUserData(auth, run.zone, serverId, 'cloud-init', text),
      // A version an earlier attempt deleted is gone as asked.
      deleteEnv: async (env) => {
        const version = env.envVersion ? { VersionId: env.envVersion } : {};
        await run.s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: env.env, ...version })).catch((error: unknown) => {
          if (!isNotFound(error)) throw error;
        });
      },
      sleep,
      log: (message) => console.info(message),
    },
    { waitMs: wait ? 3 * 60_000 : 0 },
  );
}
