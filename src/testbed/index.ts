// review status:unreviewed

import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import type { Command } from '../command';
import { loadAppConfig, loadLocalDatabases, toolDir, withFormerKey } from '../utils/app';
import pc from '../utils/colors';
import { createSpinner, printStep, spinnerFail } from '../utils/display';
import { endGroup, isAlive } from '../utils/process-group';
import { onShutdown } from '../utils/signals';

/** Above the checkout's own ports, clear of `pnpm dev` and of a second stack at offset 50 or 60. */
const portShift = 70;
/** How long the servers get to answer, the frontend build included. */
const startupTimeoutMs = 5 * 60_000;
/** How long the servers get to exit before they are killed. */
const stopTimeoutMs = 10_000;
/** The database's name in `shared/src/local-database.ts` and its service in `backend/compose.yaml`. */
const database = 'testbed';
const databaseService = 'db_testbed';
/**
 * What the servers of a measured testbed get: the template's API then leaves out the checks development runs on every
 * answer, as production does. A template that does not read the name checks as before.
 */
const measuredEnv = { SKIP_AUTHORING_CHECKS: 'true' };

/** The part of the app's development config a testbed reads. */
export const appConfigSchema = withFormerKey(
  z.object({
    frontendUrl: z.string(),
    apiUrl: z.string(),
    devPortOffset: z.number(),
    services: z.record(z.string(), z.object({ enabled: z.boolean(), port: z.number(), internalPort: z.number().optional() })),
  }),
  'apiUrl',
  'backendUrl',
);

/**
 * What a testbed's database holds: the app's own seed (`pnpm seed`), or the curated `showcase.app.json` its marketing
 * screenshots show (`pnpm seed showcase`). A start that asks for the other one seeds a new database, and every showcase
 * start does.
 */
type TestbedData = 'seed' | 'showcase';

/** The app's showcase, relative to its root. */
const showcaseFile = 'backend/scripts/seeds/showcase.app.json';
/** Its name before the template gave app files an `.app.` name, read until 1.0. */
const showcaseFileBefore = 'backend/scripts/seeds/showcase.json';
const showcasePath = (repoRoot: string) => [showcaseFile, showcaseFileBefore].map((file) => join(repoRoot, file)).find((path) => existsSync(path));

/** Whether the app keeps a showcase for its screenshots. */
export const hasShowcase = (repoRoot: string) => showcasePath(repoRoot) !== undefined;

/** The user the showcase seed creates as its admin, and the one a command signs in as. */
function showcaseAdmin(repoRoot: string): string {
  const path = showcasePath(repoRoot);
  if (!path) throw new Error(`this app keeps no ${showcaseFile}`);
  const { admin } = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof admin?.email !== 'string') throw new Error(`${showcaseFile} names no admin email`);
  return admin.email;
}

interface TestbedOptions {
  job: 'start' | 'stop';
  /** Start from an empty database. */
  fresh: boolean;
  /** Hold the showcase, for a screenshot review loop. */
  showcase: boolean;
  /** What to run against the testbed: the words after `--`. */
  command: string[];
}

/** A testbed a tool runs against: where it answers, and the env that points a process at it. */
export interface TestbedHandle {
  frontendUrl: string;
  apiUrl: string;
  /** `DEV_PORT_OFFSET` of the testbed's servers. */
  portOffset: number;
  /** Ports, database URLs and the seeded admin, over this process's own env. */
  env: NodeJS.ProcessEnv;
  /** The database's container, for `docker exec`. */
  container: string;
  data: TestbedData;
}

interface Testbed extends TestbedHandle {
  repoRoot: string;
  databasePort: number;
  /** Every port its servers listen on. */
  ports: number[];
  yjs: boolean;
  /** Whether the servers get `measuredEnv`, asked for or already in this process's own env. */
  measured: boolean;
  /** `<git common dir>/cella-testbed/`: the lock and the servers' log. One per repository, as the database is. */
  stateDir: string;
}

/** The process that holds a running testbed, written to `lock.json` while it runs. */
interface Lock {
  pid: number;
  repoRoot: string;
  frontendUrl: string;
  data: TestbedData;
  /** Absent in a lock an older CLI wrote, which counts as not measured. */
  measured?: boolean;
}

const shiftPort = (url: string) => {
  const next = new URL(url);
  next.port = String(Number(next.port) + portShift);
  return next.toString().replace(/\/$/, '');
};

async function resolveTestbed(repoRoot: string, data: TestbedData = 'seed', blankEnv: string[] = [], measured = false): Promise<Testbed> {
  const [facts, databases] = await Promise.all([loadAppConfig(repoRoot, appConfigSchema), loadLocalDatabases(repoRoot)]);
  const databasePort = databases.port(database);
  if (!Number.isInteger(databasePort)) {
    throw new Error('shared/src/local-database.ts names no testbed database: upgrade the app from cella first');
  }
  const composeEnv = databases.composeEnv();
  const envFile = join(repoRoot, '.env');
  const fileEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
  const portOffset = facts.devPortOffset + portShift;

  return {
    repoRoot,
    frontendUrl: shiftPort(facts.frontendUrl),
    apiUrl: shiftPort(facts.apiUrl),
    databasePort,
    portOffset,
    env: {
      // The seed creates the admin that the env file names, and a command signs in as that user
      ...(fileEnv.ADMIN_EMAIL ? { ADMIN_EMAIL: fileEnv.ADMIN_EMAIL } : {}),
      ...process.env,
      ...(data === 'showcase' ? { ADMIN_EMAIL: showcaseAdmin(repoRoot) } : {}),
      ...composeEnv,
      // An empty string wins over the value in .env
      ...Object.fromEntries(blankEnv.map((name) => [name, ''])),
      ...(measured ? measuredEnv : {}),
      NODE_ENV: 'development',
      DATABASE_URL: databases.url(database, 'runtime_role'),
      DATABASE_ADMIN_URL: databases.url(database, 'postgres'),
      DATABASE_CDC_URL: databases.url(database, 'admin_role'),
      DATABASE_YJS_URL: databases.url(database, 'yjs_role'),
      DEV_PORT_OFFSET: String(portOffset),
      // The system pages need system admin access from this machine
      SYSTEM_ADMIN_IP_ALLOWLIST: '*',
    },
    measured: measured || Object.entries(measuredEnv).every(([name, value]) => process.env[name] === value),
    ports: Object.values(facts.services).flatMap(({ port, internalPort }) =>
      (internalPort === undefined ? [port] : [port, internalPort]).map((value) => value + portShift),
    ),
    container: `${composeEnv.PROJECT_SLUG}_${databaseService}`,
    data,
    yjs: facts.services.yjs?.enabled ?? false,
    stateDir: toolDir(repoRoot, 'testbed', 'repository'),
  };
}

const lockPath = (testbed: Testbed) => join(testbed.stateDir, 'lock.json');
const logPath = (testbed: Testbed) => join(testbed.stateDir, 'testbed.log');
const dataPath = (testbed: Testbed) => join(testbed.stateDir, 'data.json');

/** What the kept database was seeded with; undefined when no start recorded it. */
function heldData(testbed: Testbed): TestbedData | undefined {
  try {
    return JSON.parse(readFileSync(dataPath(testbed), 'utf8')).data === 'showcase' ? 'showcase' : 'seed';
  } catch {
    return undefined;
  }
}

const describeData = (data: TestbedData) => (data === 'showcase' ? 'the showcase' : 'the seed data');

/** The lock of a testbed whose process still runs. */
function readLock(testbed: Testbed): Lock | undefined {
  try {
    const lock: Lock = JSON.parse(readFileSync(lockPath(testbed), 'utf8'));
    return isAlive(lock.pid) ? lock : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Claims `lock.json` for this process with an exclusive create, taking over the lock of a process that has exited.
 * @throws when a live process holds it
 */
function claimLock(testbed: Testbed): void {
  const { repoRoot, frontendUrl, data, measured } = testbed;
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(lockPath(testbed), JSON.stringify({ pid: process.pid, repoRoot, frontendUrl, data, measured } satisfies Lock), {
        flag: 'wx',
        mode: 0o600,
      });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt > 1) throw error;
      const holder = readLock(testbed);
      if (holder) throw new Error(`a testbed of ${holder.repoRoot} already runs at ${holder.frontendUrl}: \`pnpm testbed stop\` ends it`);
      rmSync(lockPath(testbed), { force: true });
    }
  }
}

const reachable = (url: string) =>
  fetch(url, { signal: AbortSignal.timeout(2000) }).then(
    (response) => response.status < 500,
    () => false,
  );

function compose(testbed: Testbed, args: string[], stdio: 'inherit' | 'ignore' = 'ignore'): boolean {
  const composeArgs = ['compose', '-f', 'backend/compose.yaml', '--profile', database, ...args];
  return spawnSync('docker', composeArgs, { cwd: testbed.repoRoot, env: testbed.env, stdio }).status === 0;
}

/** The database container and its volume go, so the next start migrates and seeds from nothing. */
function removeDatabase(testbed: Testbed): void {
  const inspect = spawnSync('docker', ['inspect', '-f', '{{range .Mounts}}{{.Name}} {{end}}', testbed.container], {
    encoding: 'utf8',
  });
  if (inspect.status !== 0) return;
  spawnSync('docker', ['rm', '-f', testbed.container], { stdio: 'ignore' });
  for (const volume of inspect.stdout.trim().split(' ').filter(Boolean)) {
    spawnSync('docker', ['volume', 'rm', volume], { stdio: 'ignore' });
  }
}

function isSeeded(testbed: Testbed): boolean {
  const users = spawnSync('docker', ['exec', testbed.container, 'psql', '-U', 'postgres', '-tAc', 'select count(*) from users'], {
    encoding: 'utf8',
  });
  return users.status === 0 && Number(users.stdout.trim()) > 0;
}

/** A process that listens on one of the testbed's ports. */
interface Listener {
  pid: number;
  group: number;
  command: string;
}

/** Whatever listens on the testbed's ports: what a testbed left behind still runs. */
function listeners(testbed: Testbed): Listener[] {
  const pids = new Set<string>();
  for (const port of testbed.ports) {
    const found = spawnSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout;
    for (const pid of found.split('\n').filter(Boolean)) pids.add(pid);
  }
  return [...pids].map((pid) => {
    const [group = '', ...command] = spawnSync('ps', ['-o', 'pgid=,command=', '-p', pid], { encoding: 'utf8' }).stdout.trim().split(/\s+/);
    return { pid: Number(pid), group: Number(group), command: command.join(' ') };
  });
}

function logTail(testbed: Testbed, lines = 30): string {
  if (!existsSync(logPath(testbed))) return '';
  return readFileSync(logPath(testbed), 'utf8').trimEnd().split('\n').slice(-lines).join('\n');
}

/** Waits until the frontend and the API answer; ends early with `failure()` once `alive()` turns false. */
async function untilAnswering(testbed: Testbed, alive: () => boolean, failure: () => string): Promise<void> {
  const deadline = Date.now() + startupTimeoutMs;
  while (!((await reachable(testbed.frontendUrl)) && (await reachable(`${testbed.apiUrl}/health`)))) {
    if (!alive()) throw new Error(failure());
    if (Date.now() > deadline) throw new Error(`nothing answered at ${testbed.frontendUrl} within five minutes`);
    await sleep(2000);
  }
}

/** A started testbed: `exited` settles when its servers exit by themselves. */
interface Started {
  stop: () => Promise<void>;
  exited: Promise<void>;
}

/** Starts the database and the servers, and resolves once both answer; `drop` removes the database on stop. */
async function startTestbed(testbed: Testbed, fresh: boolean, drop = false): Promise<Started> {
  if (await reachable(testbed.frontendUrl)) {
    throw new Error(`something already answers at ${testbed.frontendUrl}: \`pnpm testbed stop\` ends a testbed left behind`);
  }
  mkdirSync(testbed.stateDir, { recursive: true });
  // The log holds what the servers print, a session or a key among it
  chmodSync(testbed.stateDir, 0o700);
  // Claimed before the database starts, so a second start during the seed finds it
  claimLock(testbed);
  const log = openSync(logPath(testbed), 'w', 0o600);
  let stack: ChildProcess | undefined;
  let stopped = false;

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    const spinner = createSpinner('stopping the testbed');
    // The group outlives its shell: a relay started beside `pnpm offline` runs on when that one exits
    if (stack?.pid !== undefined) await endGroup(stack.pid, stopTimeoutMs);
    if (drop) removeDatabase(testbed);
    else compose(testbed, ['stop', databaseService]);
    if (readLock(testbed)?.pid === process.pid) rmSync(lockPath(testbed), { force: true });
    closeSync(log);
    spinner.stop();
    const database = drop ? 'removed, the next start seeds a new one' : 'kept for the next start';
    printStep('stopped', pc.dim(`database container ${testbed.container} ${database}`));
    forget();
  };
  const forget = onShutdown(stop);

  try {
    // The showcase's times are relative to its seed, so it never starts from a kept database, which would show them aged
    if (fresh || testbed.data === 'showcase' || heldData(testbed) !== testbed.data) removeDatabase(testbed);
    const spinner = createSpinner(`starting the database on port ${testbed.databasePort}`);
    if (!compose(testbed, ['up', '-d', '--wait', databaseService])) {
      throw new Error('the testbed database did not start: is Docker running?');
    }

    // A new volume gets the schema and the seed data; a kept one gets the migrations added since
    const seeded = isSeeded(testbed);
    spinner.text = seeded ? 'migrating the database' : `migrating the database and seeding ${describeData(testbed.data)}`;
    const seed = testbed.data === 'showcase' ? ['seed', 'showcase'] : ['seed'];
    const prepare = seeded ? ['--filter', 'backend', 'migrate'] : seed;
    const prepared = spawnSync('pnpm', prepare, {
      cwd: testbed.repoRoot,
      env: testbed.env,
      stdio: ['ignore', log, log],
    });
    if (prepared.status !== 0) throw new Error(`\`pnpm ${prepare.join(' ')}\` failed:\n${logTail(testbed)}`);
    writeFileSync(dataPath(testbed), JSON.stringify({ data: testbed.data }), { mode: 0o600 });
    printStep('database', `${seeded ? 'migrated' : `seeded with ${describeData(testbed.data)}`}, port ${testbed.databasePort}`);

    // `pnpm offline` starts no Yjs relay; with one the editors show their usual sync status. The relay is picked by
    // its folder: its package name differs between template versions
    const relay = testbed.yjs ? 'pnpm --filter ./yjs dev & ' : '';
    stack = spawn('sh', ['-c', `${relay}pnpm offline`], {
      cwd: testbed.repoRoot,
      env: testbed.env,
      // Its own process group, so one signal stops the servers, the workers and the frontend preview together
      detached: true,
      stdio: ['ignore', log, log],
    });

    createSpinner('building the frontend and starting the servers');
    const servers = stack;
    await untilAnswering(
      testbed,
      () => servers.exitCode === null,
      () => `the servers stopped while starting:\n${logTail(testbed)}`,
    );
    printStep('servers', `${testbed.frontendUrl}, ports shifted by ${testbed.portOffset}`);
  } catch (error) {
    await stop();
    throw error;
  }

  const running = stack;
  return {
    stop,
    // A stop ends the servers too; only an exit nobody asked for settles this
    exited: new Promise((done) => running.once('exit', () => !stopped && done())),
  };
}

/** Runs `command` in the app's root with `env`, in the foreground; resolves to its exit code. */
export function runCommand(repoRoot: string, env: NodeJS.ProcessEnv, command: string[]): Promise<number> {
  const [program, ...args] = command;
  const child = spawn(program, args, { cwd: repoRoot, env, stdio: 'inherit' });
  return new Promise((done) => {
    child.once('error', (error) => {
      spinnerFail(`${program}: ${error.message}`);
      done(127);
    });
    // A shell reports a process a signal ended as 128 plus the signal's number
    child.once('exit', (code, signal) => done(code ?? 128 + (signal ? constants.signals[signal] : 0)));
  });
}

async function stopTestbed(testbed: Testbed): Promise<number> {
  const lock = readLock(testbed);
  if (lock) {
    // The process that holds it stops its servers and the database on SIGTERM
    process.kill(lock.pid, 'SIGTERM');
    const deadline = Date.now() + stopTimeoutMs + 5000;
    while (isAlive(lock.pid) && Date.now() < deadline) await sleep(250);
  }
  const groups = new Set(listeners(testbed).flatMap(({ group }) => (group > 1 ? [group] : [])));
  await Promise.all([...groups].map((group) => endGroup(group, stopTimeoutMs)));
  compose(testbed, ['stop', databaseService]);
  rmSync(lockPath(testbed), { force: true });
  const survivors = listeners(testbed);
  if (survivors.length > 0) {
    const named = survivors.map(({ pid, command }) => `  ${pid} ${command}`).join('\n');
    spinnerFail(`these still listen on the testbed's ports:\n${named}`);
    return 1;
  }
  printStep('stopped', lock || groups.size > 0 ? (lock?.frontendUrl ?? testbed.frontendUrl) : pc.dim('no testbed was running'));
  return 0;
}

/** The lock of a running testbed this checkout may use; refuses one another checkout holds. */
function ownLock(testbed: Testbed): Lock | undefined {
  const lock = readLock(testbed);
  if (lock && lock.repoRoot !== testbed.repoRoot) {
    throw new Error(`a testbed of ${lock.repoRoot} uses the database: \`pnpm testbed stop\` ends it`);
  }
  return lock;
}

/**
 * Runs `use` against a testbed: the one this checkout holds, once it answers, else one started for it and stopped after,
 * ctrl-c included. A `destructive` command writes and deletes rows, so it gets a testbed of its own on a new database,
 * removed after the run. `blankEnv` names the env the servers get as an empty string. A `measured` command gets servers
 * with `measuredEnv`.
 * @throws for a destructive command while any testbed runs, and for a measured one while a testbed without that env runs
 */
export async function withTestbed<T>(
  repoRoot: string,
  use: (testbed: TestbedHandle) => Promise<T>,
  { fresh = false, destructive = false, data = 'seed' as TestbedData, blankEnv = [] as string[], measured = false } = {},
): Promise<T> {
  const testbed = await resolveTestbed(repoRoot, data, blankEnv, measured);
  const lock = ownLock(testbed);
  if (lock && (destructive || lock.data !== data || (measured && !lock.measured))) {
    const needs = destructive
      ? 'one of its own'
      : lock.data !== data
        ? `${describeData(data)}, and that one holds ${describeData(lock.data)}`
        : 'servers without the checks development makes on every answer';
    throw new Error(`a testbed runs at ${lock.frontendUrl}: this command needs ${needs}, so stop that one first (\`pnpm testbed stop\`)`);
  }
  if (lock) {
    await untilAnswering(
      testbed,
      () => isAlive(lock.pid),
      () => 'the testbed stopped while starting',
    );
    return use(testbed);
  }
  const started = await startTestbed(testbed, fresh || destructive, destructive);
  try {
    return await use(testbed);
  } finally {
    await started.stop();
  }
}

async function runTestbed(repoRoot: string, options: TestbedOptions): Promise<number> {
  if (options.job === 'stop') return stopTestbed(await resolveTestbed(repoRoot));
  if (options.showcase && !hasShowcase(repoRoot)) throw new Error(`this app keeps no ${showcaseFile}`);
  const data: TestbedData = options.showcase ? 'showcase' : 'seed';
  if (options.command.length > 0) {
    return withTestbed(repoRoot, (testbed) => runCommand(repoRoot, testbed.env, options.command), { ...options, data });
  }

  const testbed = await resolveTestbed(repoRoot, data);
  const lock = ownLock(testbed);
  if (lock) {
    throw new Error(`a testbed already runs at ${lock.frontendUrl}: \`pnpm testbed -- <command>\` runs against it`);
  }
  const started = await startTestbed(testbed, options.fresh);
  console.info();
  console.info(`  ${pc.bold(testbed.frontendUrl)}`);
  console.info(`  ${pc.dim('run a command against it:')} pnpm testbed -- <command>`);
  console.info(`  ${pc.dim('servers log:')} ${logPath(testbed)}`);
  console.info(`  ${pc.dim('ctrl-c stops it')}`);
  console.info();
  // Ctrl-C stops it through the shutdown handler; reaching the next line means the servers exited by themselves
  await started.exited;
  spinnerFail(`the servers stopped by themselves:\n${logTail(testbed)}`);
  await started.stop();
  return 1;
}

export const testbedCommand: Command<TestbedOptions, TestbedOptions['job']> = {
  name: 'testbed',
  group: 'develop',
  // The app runs it through a root script of its own, `pnpm testbed`
  inMenu: () => false,
  description: 'a throwaway copy of the app on its own seeded database and ports, beside pnpm dev',
  summary: 'a throwaway copy of the app beside pnpm dev',
  jobs: [
    ['start', 'start it and hold it until ctrl-c'],
    ['stop', 'stop the testbed that runs, or one left behind'],
  ],
  options: [
    ['--fresh', 'start from an empty database: migrate and seed it again', 'start'],
    ['--showcase', 'hold the showcase seed, which the screenshots shoot, for a review loop', 'start'],
  ],
  passthrough: ['command', "after `--`: run it against the testbed (this checkout's running one, else one started for it and stopped after)"],
  parse: ({ job, opts, passthrough }) => {
    if (job === 'stop' && passthrough.length > 0) throw new Error('stop takes no command');
    return { job, fresh: opts.fresh === true, showcase: opts.showcase === true, command: passthrough };
  },
  run: runTestbed,
};
