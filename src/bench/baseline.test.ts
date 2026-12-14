// review status:unreviewed

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type BaselineEntry, baselineFile, compareBaseline, loadBaseline, runnerEpoch, saveBaseline } from './baseline';

const entry = (overrides: Partial<BaselineEntry> = {}): BaselineEntry => ({
  runner: runnerEpoch,
  timestamp: '2026-10-20T10:00:00.000Z',
  scenario: 'get-me',
  stack: 'dev',
  requests: 40_000,
  requestRate: 1600,
  mean: 3,
  p50: 2,
  p95: 6,
  p99: 9,
  errors: 0,
  vusersCreated: 2000,
  vusersFailed: 0,
  primary: { metric: 'http.response_time.p95', value: 6 },
  endpoints: {},
  ...overrides,
});

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-baseline-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('baselines', () => {
  it('compares only with entries of this runner epoch', () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'baselines'));
    writeFileSync(baselineFile(dir, 'get-me'), JSON.stringify([{ timestamp: '2026-10-09T00:00:00.000Z', scenario: 'get-me', p95: 7 }]));
    const dev = entry();
    expect(loadBaseline(dir, dev)).toEqual({ baseline: null, older: 1 });

    expect(saveBaseline(dir, entry())).toBe(2);
    const history = JSON.parse(readFileSync(baselineFile(dir, 'get-me'), 'utf8')) as { runner?: string }[];
    expect(history.map((run) => run.runner)).toEqual([undefined, runnerEpoch]);
    expect(loadBaseline(dir, dev)).toEqual({ baseline: { ...entry(), runs: 1 }, older: 1 });
    expect(loadBaseline(dir, { ...dev, scenario: 'page-load' })).toEqual({ baseline: null, older: 0 });
  });

  it('compares only with entries of the same stack and round trip, an entry without one at 0', () => {
    const dir = tempDir();
    const near = entry();
    const far = entry({ rttMs: 50, timestamp: '2026-10-21T10:00:00.000Z' });
    const testbed = entry({ stack: 'testbed', timestamp: '2026-10-22T10:00:00.000Z' });
    saveBaseline(dir, near);
    saveBaseline(dir, far);
    saveBaseline(dir, testbed);
    expect(loadBaseline(dir, entry()).baseline).toMatchObject(near);
    expect(loadBaseline(dir, entry({ rttMs: 50 })).baseline).toMatchObject(far);
    expect(loadBaseline(dir, entry({ rttMs: 100 })).baseline).toBeNull();
    expect(loadBaseline(dir, entry({ stack: 'testbed' })).baseline).toMatchObject(testbed);
    expect(loadBaseline(dir, entry({ stack: 'testbed', rttMs: 50 })).baseline).toBeNull();
  });

  it('compares with the median of the last five runs, so one run beside other work moves nothing', () => {
    const dir = tempDir();
    const runs = [900, 6, 7, 80, 5, 8];
    for (const p95 of runs) saveBaseline(dir, entry({ p95, primary: { metric: 'http.response_time.p95', value: p95 } }));
    expect(loadBaseline(dir, entry()).baseline).toMatchObject({ runs: 5, p95: 7, primary: { value: 7 } });
  });

  it('lists the primary first, then the HTTP percentiles and the rate', () => {
    const now = entry({
      primary: { metric: 'sync.fetch_ms.p95', value: 30 },
      p50: 2,
      p95: 12,
      p99: 9,
      requestRate: 1600,
    });
    const before = entry({
      primary: { metric: 'sync.fetch_ms.p95', value: 40 },
      p50: 2,
      p95: 6,
      p99: 0,
      requestRate: 800,
    });
    expect(compareBaseline(now, before).map(({ label, pct }) => [label, pct])).toEqual([
      ['sync.fetch_ms.p95', -25],
      ['p50', 0],
      ['p95', 100],
      ['p99', null],
      ['req/s', 100],
    ]);
  });
});
