// review:unreviewed

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isServing, waitForPools } from './lb-pools';

describe('the pool read', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const stat = (backend_id: string, ip: string, server_state: string) => ({ backend_id, ip, server_state, last_health_check_status: 'failed' });

  it('counts an address as serving only while its pool holds it running, whatever the last check status says', () => {
    const stats = [stat('pool', '10.0.0.3', 'running'), stat('pool', '10.0.0.4', 'stopped'), stat('other', '10.0.0.4', 'running')];
    expect(isServing(stats, 'pool', '10.0.0.3')).toBe(true);
    expect(isServing(stats, 'pool', '10.0.0.4')).toBe(false);
    expect(isServing([stat('pool', '10.0.0.3', 'starting')], 'pool', '10.0.0.3')).toBe(false);
  });

  it('waits until every pool of a role serves the address, and until none routes to it once it drains', async () => {
    const rounds = [
      [stat('api', '10.0.0.3', 'starting')],
      [stat('api', '10.0.0.3', 'running'), stat('internal', '10.0.0.3', 'stopped')],
      [stat('api', '10.0.0.3', 'running'), stat('internal', '10.0.0.3', 'running')],
    ];
    let read = 0;
    const stats = async () => rounds[Math.min(read++, rounds.length - 1)] ?? [];
    const serving = waitForPools({ backendIds: ['api', 'internal'], address: '10.0.0.3', want: 'serving', stats, timeoutMs: 60_000 });
    await vi.advanceTimersByTimeAsync(6_000);
    expect([await serving, read]).toEqual(['done', 3]);
    const out = await waitForPools({
      backendIds: ['api'],
      address: '10.0.0.3',
      want: 'out',
      stats: async () => [stat('api', '10.0.0.3', 'stopped')],
      timeoutMs: 1,
    });
    expect(out).toBe('done');
  });

  it('ends at once when the boot diagnostics say the boot failed, and at its timeout otherwise', async () => {
    const stats = async () => [stat('api', '10.0.0.3', 'stopped')];
    expect(
      await waitForPools({ backendIds: ['api'], address: '10.0.0.3', want: 'serving', stats, timeoutMs: 60_000, failed: async () => true }),
    ).toBe('failed');
    const started = Date.now();
    const outcome = waitForPools({
      backendIds: ['api'],
      address: '10.0.0.3',
      want: 'serving',
      stats: async () => Promise.reject(new Error('stats unreadable')),
      timeoutMs: 9_000,
    });
    await vi.runAllTimersAsync();
    expect([await outcome, Date.now() - started]).toEqual(['timeout', 9_000]);
  });
});
