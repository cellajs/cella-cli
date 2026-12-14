// review:unreviewed

import { execFile } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { BenchPool } from './seeds';

const run = promisify(execFile);

type TableCounters = { ins: number; upd: number; del: number; scans: number };

/** pg_stat counters of the bench database at one moment; differences between two give the database's work. */
export interface DbCounters {
  /** Epoch ms of the read. */
  at: number;
  commits: number;
  rollbacks: number;
  inserted: number;
  updated: number;
  deleted: number;
  fetched: number;
  walLsn: string;
  tables: Record<string, TableCounters>;
}

interface ProcessSummary {
  name: string;
  /** Null when nothing listened on the target's port at the start. */
  pid: number | null;
  cpuMeanPct: number;
  cpuMaxPct: number;
  rssMaxMb: number;
  dbConnectionsMax: number;
}

export interface WindowSummary {
  processes: ProcessSummary[];
  /** Null without docker or a container that publishes the database port. */
  dbContainer: { name: string; cpuMeanPct: number; cpuMaxPct: number; memMaxMb: number } | null;
  dbSessions: {
    totalMax: number;
    activeMean: number;
    lockWaitMean: number;
    lockWaitMax: number;
    /** The most sessions each `application_name` held at once; a session without a name counts under `''`. */
    sessionsByApplication: Record<string, number>;
  };
  /** Share of sampled active backends per `wait_event_type:wait_event`, `CPU` for none. */
  waitProfile: Record<string, number>;
}

export interface StackSampler {
  counters(): Promise<DbCounters>;
  /** Summarizes the samples taken between `from` and `to` (epoch ms). */
  summarize(from: number, to: number): WindowSummary;
  /** Ends the sampling; the pool stays open for its owner to end. */
  stop(): Promise<void>;
}

interface Timed<T> {
  at: number;
  value: T;
}

async function pidOnPort(port: number): Promise<number | null> {
  try {
    const { stdout } = await run('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN']);
    const pid = Number(stdout.trim().split('\n')[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** `ps` cumulative CPU time, `[dd-][hh:]mm:ss.cc`, in seconds. */
function cpuSeconds(time: string): number {
  let rest = time.trim();
  let days = 0;
  const dash = rest.indexOf('-');
  if (dash >= 0) {
    days = Number(rest.slice(0, dash));
    rest = rest.slice(dash + 1);
  }
  return days * 86_400 + rest.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

/** The container publishing the database port; null without docker or a match. */
async function dbContainerName(port: string): Promise<string | null> {
  try {
    const { stdout } = await run('docker', ['ps', '--filter', `publish=${port}`, '--format', '{{.Names}}']);
    return stdout.trim().split('\n')[0] || null;
  } catch {
    return null;
  }
}

/** Docker's `12.5MiB` style sizes, in MB. */
function megabytes(size: string): number {
  const match = /([\d.]+)\s*([KMG]i?B|B)/i.exec(size);
  if (!match) return 0;
  const factor: Record<string, number> = { b: 1 / 1_048_576, kib: 1 / 1024, kb: 1 / 1024, mib: 1, mb: 1, gib: 1024, gb: 1024 };
  return Number(match[1]) * (factor[match[2].toLowerCase()] ?? 1);
}

/** pg returns int8 columns as strings; the per-table sums arrive as JSON numbers. */
type DbCountersRow = {
  xact_commit: string;
  xact_rollback: string;
  tup_inserted: string;
  tup_updated: string;
  tup_deleted: string;
  tup_fetched: string;
  lsn: string;
  tables: DbCounters['tables'] | null;
};

async function readDbCounters(pool: BenchPool, tables: string[]): Promise<DbCounters> {
  const { rows } = await pool.query<DbCountersRow>(
    `SELECT d.xact_commit, d.xact_rollback, d.tup_inserted, d.tup_updated, d.tup_deleted, d.tup_fetched, pg_current_wal_lsn()::text AS lsn,
       (SELECT json_object_agg(rel, json_build_object('ins', ins, 'upd', upd, 'del', del, 'scans', scans)) FROM (
          SELECT relname AS rel, sum(n_tup_ins) AS ins, sum(n_tup_upd) AS upd, sum(n_tup_del) AS del, sum(seq_scan + coalesce(idx_scan, 0)) AS scans
          FROM pg_stat_user_tables WHERE relname = ANY($1) GROUP BY 1) t) AS tables
     FROM pg_stat_database d WHERE d.datname = current_database()`,
    [tables],
  );
  const row = rows[0];
  return {
    at: Date.now(),
    commits: Number(row.xact_commit),
    rollbacks: Number(row.xact_rollback),
    inserted: Number(row.tup_inserted),
    updated: Number(row.tup_updated),
    deleted: Number(row.tup_deleted),
    fetched: Number(row.tup_fetched),
    walLsn: row.lsn,
    tables: row.tables ?? {},
  };
}

/** Bytes of WAL written between two reads of the counters. */
export async function walBytesBetween(pool: BenchPool, from: DbCounters, to: DbCounters): Promise<number> {
  // A numeric, which pg returns as a string.
  const { rows } = await pool.query<{ bytes: string }>('SELECT pg_wal_lsn_diff($1, $2) AS bytes', [to.walLsn, from.walLsn]);
  return Number(rows[0].bytes);
}

/** What each sampled table took between two reads of the counters, and the time between them. */
export function dbCounterDeltas(from: DbCounters, to: DbCounters): { tables: Record<string, TableCounters>; ms: number } {
  const tables: Record<string, TableCounters> = {};
  for (const [name, t] of Object.entries(to.tables)) {
    const f = from.tables[name] ?? { ins: 0, upd: 0, del: 0, scans: 0 };
    tables[name] = { ins: t.ins - f.ins, upd: t.upd - f.upd, del: t.del - f.del, scans: t.scans - f.scans };
  }
  return { tables, ms: to.at - from.at };
}

const mean = (values: number[]) => (values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length);
const max = (values: number[]) => values.reduce((a, b) => Math.max(a, b), 0);

/**
 * Samples the running stack during a scenario; without lsof, docker or a target's process, that source stays empty.
 * @param pool Two connections serve it: the session sample runs every half second beside the counter reads.
 * @param dbUrl Its port finds the stack's database connections and the container that publishes it.
 * @param targets The stack's processes, each found by the TCP port it listens on.
 * @param tables The tables whose row counters `counters()` reads.
 */
export async function startStackSampler(
  pool: BenchPool,
  dbUrl: string,
  targets: { name: string; port: number }[],
  tables: string[],
): Promise<StackSampler> {
  const pids = await Promise.all(targets.map((t) => pidOnPort(t.port)));
  const dbPort = new URL(dbUrl).port || '5432';
  const container = await dbContainerName(dbPort);

  const cpu: Timed<{ pct: (number | null)[]; rssMb: (number | null)[] }>[] = [];
  const conns: Timed<number[]>[] = [];
  const docker: Timed<{ cpuPct: number; memMb: number }>[] = [];
  const sessions: Timed<{ total: number; active: number; lockWaits: number; byApplication: Record<string, number>; waits: string[] }>[] = [];

  let stopped = false;
  let lastCpu: { at: number; seconds: (number | null)[] } | null = null;
  const livePids = pids.filter((pid): pid is number => pid !== null);

  const sampleProcesses = async () => {
    if (livePids.length === 0) return;
    const { stdout } = await run('ps', ['-o', 'pid=,time=,rss=', '-p', livePids.join(',')]).catch(() => ({ stdout: '' }));
    const byPid = new Map<number, { seconds: number; rssMb: number }>();
    for (const line of stdout.trim().split('\n')) {
      const [pid, time, rss] = line.trim().split(/\s+/);
      if (pid) byPid.set(Number(pid), { seconds: cpuSeconds(time), rssMb: Number(rss) / 1024 });
    }
    const at = Date.now();
    const seconds = pids.map((pid) => (pid === null ? null : (byPid.get(pid)?.seconds ?? null)));
    if (lastCpu) {
      const wall = (at - lastCpu.at) / 1000;
      const prev = lastCpu.seconds;
      cpu.push({
        at,
        value: {
          pct: seconds.map((s, i) => {
            const before = prev[i];
            return s === null || before === null ? null : (100 * (s - before)) / wall;
          }),
          rssMb: pids.map((pid) => (pid === null ? null : (byPid.get(pid)?.rssMb ?? null))),
        },
      });
    }
    lastCpu = { at, seconds };
  };

  const sampleConnections = async () => {
    if (livePids.length === 0) return;
    const { stdout } = await run('lsof', ['-nP', '-a', '-p', livePids.join(','), `-iTCP:${dbPort}`, '-sTCP:ESTABLISHED']).catch(() => ({
      stdout: '',
    }));
    const counts = pids.map(() => 0);
    for (const line of stdout.split('\n').slice(1)) {
      const index = pids.indexOf(Number(line.trim().split(/\s+/)[1]));
      if (index >= 0) counts[index]++;
    }
    conns.push({ at: Date.now(), value: counts });
  };

  const sampleDocker = async () => {
    if (!container) return;
    const { stdout } = await run('docker', ['stats', '--no-stream', '--format', '{{.CPUPerc}}|{{.MemUsage}}', container]).catch(() => ({
      stdout: '',
    }));
    const [cpuPct, mem] = stdout.trim().split('|');
    if (cpuPct) docker.push({ at: Date.now(), value: { cpuPct: Number.parseFloat(cpuPct), memMb: megabytes(mem ?? '') } });
  };

  const sampleSessions = async () => {
    const { rows } = await pool.query<{
      state: string | null;
      wait_event_type: string | null;
      wait_event: string | null;
      application_name: string | null;
    }>(
      `SELECT state, wait_event_type, wait_event, application_name FROM pg_stat_activity
       WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()`,
    );
    const active = rows.filter((r) => r.state === 'active');
    const byApplication: Record<string, number> = {};
    for (const { application_name } of rows) byApplication[application_name ?? ''] = (byApplication[application_name ?? ''] ?? 0) + 1;
    sessions.push({
      at: Date.now(),
      value: {
        total: rows.length,
        active: active.length,
        lockWaits: active.filter((r) => r.wait_event_type === 'Lock').length,
        byApplication,
        waits: active.map((r) => (r.wait_event_type ? `${r.wait_event_type}:${r.wait_event}` : 'CPU')),
      },
    });
  };

  const loop = (ms: number, fn: () => Promise<void>) =>
    (async () => {
      while (!stopped) {
        const started = Date.now();
        await fn().catch(() => undefined);
        await sleep(Math.max(0, ms - (Date.now() - started)));
      }
    })();

  const loops = [loop(2000, sampleProcesses), loop(5000, sampleConnections), loop(3000, sampleDocker), loop(500, sampleSessions)];

  const summarize = (from: number, to: number): WindowSummary => {
    const inWindow = <T>(samples: Timed<T>[]) => samples.filter((s) => s.at >= from && s.at <= to).map((s) => s.value);
    const cpuWin = inWindow(cpu);
    const connWin = inWindow(conns);
    const sessWin = inWindow(sessions);
    const dockerWin = inWindow(docker);
    const waits: Record<string, number> = {};
    let waitTotal = 0;
    const sessionsByApplication: Record<string, number> = {};
    for (const s of sessWin) {
      for (const w of s.waits) {
        waits[w] = (waits[w] ?? 0) + 1;
        waitTotal++;
      }
      for (const [name, count] of Object.entries(s.byApplication)) {
        sessionsByApplication[name] = Math.max(sessionsByApplication[name] ?? 0, count);
      }
    }
    return {
      processes: targets.map((t, i) => {
        const pcts = cpuWin.map((s) => s.pct[i]).filter((v): v is number => v !== null);
        const rss = cpuWin.map((s) => s.rssMb[i]).filter((v): v is number => v !== null);
        return {
          name: t.name,
          pid: pids[i],
          cpuMeanPct: mean(pcts),
          cpuMaxPct: max(pcts),
          rssMaxMb: max(rss),
          dbConnectionsMax: max(connWin.map((c) => c[i])),
        };
      }),
      dbContainer: container
        ? {
            name: container,
            cpuMeanPct: mean(dockerWin.map((d) => d.cpuPct)),
            cpuMaxPct: max(dockerWin.map((d) => d.cpuPct)),
            memMaxMb: max(dockerWin.map((d) => d.memMb)),
          }
        : null,
      dbSessions: {
        totalMax: max(sessWin.map((s) => s.total)),
        activeMean: mean(sessWin.map((s) => s.active)),
        lockWaitMean: mean(sessWin.map((s) => s.lockWaits)),
        lockWaitMax: max(sessWin.map((s) => s.lockWaits)),
        sessionsByApplication,
      },
      waitProfile: Object.fromEntries(
        Object.entries(waits)
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => [k, v / waitTotal]),
      ),
    };
  };

  return {
    counters: () => readDbCounters(pool, tables),
    summarize,
    async stop() {
      stopped = true;
      await Promise.all(loops);
    },
  };
}
