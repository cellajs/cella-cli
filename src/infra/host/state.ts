// review status:unreviewed

import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isRunRecord, type RunRecord } from '../lib/deploy/run-record';
import { ExitCodeError } from '../lib/utils/errors';
import { machineDir } from '../lib/utils/paths';

/** The exit status of a deploy that another deploy's lock refused: it did nothing, and the timer's next look starts its target again. */
export const hostBusyExit = 3;

/** Where a host keeps its files: one folder per app and mode, which is also its Compose project directory. */
export interface HostPaths {
  dir: string;
  /** The operator's values and the ones the engine generated, keyed by env var. */
  values: string;
  compose: string;
  /** The Compose project's `.env`, for an operator's `docker compose` in the folder; no service loads it. */
  composeEnv: string;
  dbEnv: string;
  caddyfile: string;
  /** The folder of run records, one `<run>.json` each. */
  runs: string;
  /** Holds the pid of the deploy that runs, with the id of the boot it runs in. */
  lock: string;
  /** The built frontend files of the release that deploys. */
  frontend: string;
  /** The git worktree at the target the timer deploys, which each of its deploys makes anew. */
  checkout: string;
  /** A role's static env, which Compose interpolates the file with. */
  roleEnv(role: string): string;
  roleRuntimeEnv(role: string): string;
}

/** The host's files of the app whose mode's slug is given, in this machine's folder for it. */
export function hostPaths(slug: string): HostPaths {
  return hostPathsIn(join(machineDir(slug), 'host'));
}

/** The host's files in the folder given. */
export function hostPathsIn(dir: string): HostPaths {
  return {
    dir,
    values: join(dir, 'values.env'),
    compose: join(dir, 'compose.yml'),
    composeEnv: join(dir, '.env'),
    dbEnv: join(dir, 'db.env'),
    caddyfile: join(dir, 'ingress', 'Caddyfile'),
    runs: join(dir, 'runs'),
    lock: join(dir, 'lock'),
    frontend: join(dir, 'frontend'),
    checkout: join(dir, 'checkout'),
    roleEnv: (role) => join(dir, `${role}.env`),
    roleRuntimeEnv: (role) => join(dir, `${role}.env.runtime`),
  };
}

const errorCode = (err: unknown): unknown => (err instanceof Error && 'code' in err ? err.code : undefined);

/** True while a process with the pid runs; EPERM is a process of another user. */
function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errorCode(err) === 'EPERM';
  }
}

/** The id of this boot on Linux, '' elsewhere: a pid written before a reboot names no process of this one. */
function bootId(): string {
  try {
    return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  } catch {
    return '';
  }
}

/** The pid of the live deploy a lock file names; undefined for no file, a process that is gone or one of another boot. */
export function lockHolder(lock: string): number | undefined {
  if (!existsSync(lock)) return undefined;
  const [pid, boot = ''] = readFileSync(lock, 'utf8').trim().split(' ');
  return boot === bootId() && isAlive(Number(pid)) ? Number(pid) : undefined;
}

/** Link `file` as `to`, which never replaces a file. @returns false when `to` exists */
function linked(file: string, to: string): boolean {
  try {
    linkSync(file, to);
    return true;
  } catch (err) {
    if (errorCode(err) === 'EEXIST') return false;
    throw err;
  }
}

/**
 * Take the lock for this process. The lock appears whole, as a link to a file written before. A stale lock is moved aside first, and one
 * of two deploys that find it wins the move.
 * @throws an ExitCodeError of `hostBusyExit` when a live deploy holds the lock, naming its pid
 */
function takeLock(lock: string): void {
  const held = (pid: number) => new ExitCodeError(`another deploy of this host runs as pid ${pid}: ${lock} holds it`, hostBusyExit);
  const own = `${lock}.${process.pid}`;
  const aside = `${own}.stale`;
  writeFileSync(own, `${process.pid} ${bootId()}\n`);
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (linked(own, lock)) return;
      const holder = lockHolder(lock);
      if (holder !== undefined) throw held(holder);
      try {
        renameSync(lock, aside);
      } catch (err) {
        // Its holder released it, or another deploy moved it first.
        if (errorCode(err) === 'ENOENT') continue;
        throw err;
      }
      // Another deploy took the lock between the look and the move: its file goes back, unless a third took the place.
      const moved = lockHolder(aside);
      if (moved !== undefined) linked(aside, lock);
      rmSync(aside, { force: true });
      if (moved !== undefined) throw held(moved);
    }
    throw new ExitCodeError(`${lock} changed hands while this deploy took it`, hostBusyExit);
  } finally {
    rmSync(own, { force: true });
  }
}

/**
 * Run `work` while this process holds the host's lock, and remove the lock when it settles. A lock whose process is gone is taken over.
 * The state folder is the owner's alone from here on, whoever made it.
 * @throws when a live process holds the lock, naming its pid
 */
export async function withHostLock<T>(paths: HostPaths, work: () => Promise<T>): Promise<T> {
  mkdirSync(dirname(paths.lock), { recursive: true });
  chmodSync(dirname(paths.lock), 0o700);
  takeLock(paths.lock);
  try {
    return await work();
  } finally {
    rmSync(paths.lock, { force: true });
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The host's run records, oldest first; a file that is no record is passed over, and an absent folder is no records. */
export function readRunRecords(paths: HostPaths): RunRecord[] {
  if (!existsSync(paths.runs)) return [];
  return readdirSync(paths.runs)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .flatMap((name) => {
      const parsed = parseJson(readFileSync(join(paths.runs, name), 'utf8'));
      return isRunRecord(parsed) ? [parsed] : [];
    });
}

/** Write a run's record as `runs/<run>.json`, whole at once: a reader beside the deploy never sees half a record. */
export function writeRunRecord(paths: HostPaths, record: RunRecord): void {
  mkdirSync(paths.runs, { recursive: true });
  const file = join(paths.runs, `${record.run}.json`);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}
