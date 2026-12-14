// review status:unreviewed

import { sleep as defaultSleep } from '../utils/sleep';
import { type ScwAuth, scwFetch } from './scw-fetch';

/** One server of a pool as the load balancer's stats name it. */
export interface PoolServerStat {
  backend_id: string;
  ip: string;
  /** `running` while the load balancer routes to it; `stopped` once its check failed (`starting` and `stopping` between). */
  server_state: string;
  last_health_check_status?: string;
}

/**
 * Whether a pool routes to an address: its server there is `running`. The agent answers 200 only for the release its machine was made for:
 * a running server is that release serving. `last_health_check_status` is no guide: in a measured switch it read `failed` while the server ran.
 */
export function isServing(stats: readonly PoolServerStat[], backendId: string, address: string): boolean {
  return stats.some((stat) => stat.backend_id === backendId && stat.ip === address && stat.server_state === 'running');
}

/** The load balancer's view of every server of every pool, read with `LoadBalancersReadOnly`. */
export function lbServerStats(auth: ScwAuth, zone: string, lbId: string): () => Promise<PoolServerStat[]> {
  return async () =>
    (await scwFetch<{ backend_servers_stats?: PoolServerStat[] }>(auth, 'GET', `https://api.scaleway.com/lb/v1/zones/${zone}/lbs/${lbId}/stats`))
      .backend_servers_stats ?? [];
}

/**
 * Wait until every pool given routes to `address` (`serving`), or none does any more (`out`). `failed` is asked each round: a machine
 * whose boot account says it failed ends the wait at once. A stats read that fails counts as no answer yet.
 * @returns `done`, `failed`, or `timeout` once `timeoutMs` passed
 */
export async function waitForPools(opts: {
  backendIds: readonly string[];
  address: string;
  want: 'serving' | 'out';
  stats: () => Promise<PoolServerStat[]>;
  timeoutMs: number;
  intervalMs?: number;
  failed?: () => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<'done' | 'failed' | 'timeout'> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const deadline = now() + opts.timeoutMs;
  for (;;) {
    const stats = await opts.stats().catch(() => undefined);
    if (stats) {
      const routed = opts.backendIds.map((backendId) => isServing(stats, backendId, opts.address));
      if (opts.want === 'serving' ? routed.every(Boolean) : !routed.some(Boolean)) return 'done';
    }
    if (opts.failed && (await opts.failed().catch(() => false))) return 'failed';
    if (now() >= deadline) return 'timeout';
    await sleep(opts.intervalMs ?? 3_000);
  }
}
