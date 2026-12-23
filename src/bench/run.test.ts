// review:unreviewed

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { baselineFile } from './baseline';
import { defineScenario, runScenario } from './run';

let server: Server;
let target = '';
const dataDir = mkdtempSync(join(tmpdir(), 'bench-run-'));
/** Swallows the live display and the summary. */
const output = { write: () => true, isTTY: false };

/** A full run named `name` against the test server, on the dev stack with no emulated round trip, printing nothing. */
const runOptions = (name: string) => ({ name, target, dataDir, output, short: false, stack: 'dev' as const, rttMs: 0, quiet: false });

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/ok') return setTimeout(() => res.end('ok'), 2);
    if (req.url === '/denied') {
      res.statusCode = 401;
      return res.end();
    }
    if (req.url === '/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: change\ndata: {"seq":1}\n\n');
      return setTimeout(() => res.end('event: change\ndata: {"seq":2}\n\n'), 20);
    }
    if (req.url === '/stream-open') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return res.write('event: change\ndata: {"seq":1}\n\n');
    }
    // `/hang` never responds.
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  target = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('runScenario', () => {
  it('starts every VU of the phases, times every request and saves a passing run as the baseline', async () => {
    const scenario = defineScenario({
      description: 'two requests per VU',
      phases: [{ name: 'hold', duration: 1, arrivalRate: 10 }],
      counters: ['loops'],
      checks: { maxErrorShare: 0, thresholds: { 'http.response_time.p95': 1000 }, expect: ['loops'] },
      async vu(vu) {
        for (let i = 0; i < 2; i++) {
          await vu.http.get('/ok', { name: 'GET /ok' });
          vu.counter('loops');
        }
      },
    });
    const result = await runScenario(scenario, runOptions('ok'));

    expect(result.ok).toBe(true);
    expect(result.summary.vus).toEqual({ created: 10, completed: 10, failed: 0 });
    expect(result.summary.requests).toBe(20);
    expect(result.summary.endpoints['GET /ok']).toMatchObject({
      requests: 20,
      codes: { 200: 20 },
      nonOk: 0,
      timeouts: 0,
    });
    expect(result.summary.counters.loops).toBe(20);
    expect(result.current.p50).toBeGreaterThan(0);
    expect(existsSync(baselineFile(dataDir, 'ok'))).toBe(true);
    const lines = readFileSync(result.logFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string });
    expect(lines.at(-1)?.type).toBe('summary');
    expect(lines.some((line) => line.type === 'interval')).toBe(true);
  });

  it('fails a VU on a timeout, counts it once, and fails the error-share and response checks', async () => {
    const scenario = defineScenario({
      description: 'one timeout, one 401',
      phases: [{ name: 'one', duration: 1, arrivalCount: 1 }],
      checks: { maxErrorShare: 0 },
      async vu(vu) {
        await vu.http.get('/denied');
        await vu.http.get('/hang', { timeout: 100 });
      },
    });
    const result = await runScenario(scenario, runOptions('failing'));

    expect(result.ok).toBe(false);
    expect(result.summary.counters['errors.ETIMEDOUT']).toBe(1);
    expect(result.summary.endpoints['GET /hang']).toMatchObject({ requests: 1, timeouts: 1 });
    expect(result.summary.vus).toEqual({ created: 1, completed: 0, failed: 1 });
    expect(result.summary.checks.filter((check) => !check.ok).map((check) => check.id)).toEqual(['responses', 'errorShare']);
    expect(existsSync(baselineFile(dataDir, 'failing'))).toBe(false);
  });

  it('lets a request the VU did not await finish before its connection closes', async () => {
    const scenario = defineScenario({
      description: 'fire and forget',
      phases: [{ name: 'two', duration: 1, arrivalCount: 2 }],
      async vu(vu) {
        void vu.http.get('/ok', { name: 'GET /ok' });
      },
    });
    const result = await runScenario(scenario, runOptions('forget'));
    expect(result.summary.endpoints['GET /ok']).toMatchObject({ requests: 2, codes: { 200: 2 }, errors: 0 });
  });

  it('gives each extra client of a VU a connection of its own, counted in the run and closed with the VU', async () => {
    const sockets = new Set<Socket>();
    const track = (socket: Socket) => sockets.add(socket);
    server.on('connection', track);
    const scenario = defineScenario({
      description: 'three people in one VU',
      async run(vu) {
        const people = [vu, vu.client(), vu.client()];
        await Promise.all(people.map((person) => person.http.get('/ok', { name: 'GET /ok' })));
      },
    });
    const result = await runScenario(scenario, runOptions('clients'));
    server.off('connection', track);

    expect(result.summary.endpoints['GET /ok']).toMatchObject({ requests: 3, codes: { 200: 3 } });
    expect(sockets.size).toBe(3);
    // The server closes an idle keep-alive socket only after 5 s.
    await vi.waitFor(() => expect([...sockets].every((socket) => socket.destroyed)).toBe(true));
  });

  it('ends a stream its VU left open, also when the VU throws', async () => {
    const closed = new Promise<void>((resolve) => server.once('request', (req) => req.url === '/stream-open' && req.once('close', resolve)));
    const scenario = defineScenario({
      description: 'a stream left open',
      async run(vu) {
        await new Promise<void>((heard) => void vu.client().sse('/stream-open', () => heard(), { name: 'SSE /stream-open' }));
        throw new Error('the scenario gave up');
      },
    });
    const result = await runScenario(scenario, runOptions('open-stream'));

    expect(result.summary.counters['vusers.failed']).toBe(1);
    await closed;
  });

  it('keeps a round trip out of the time to first byte and in the total time', async () => {
    const scenario = defineScenario({
      description: 'five requests in a row',
      async run(vu) {
        for (let i = 0; i < 5; i++) await vu.http.get('/ok', { name: 'GET /ok' });
      },
    });
    const near = await runScenario(scenario, runOptions('rtt-0'));
    const far = await runScenario(scenario, { ...runOptions('rtt-60'), rttMs: 60 });
    const [nearOk, farOk] = [near, far].map((result) => result.summary.endpoints['GET /ok']);

    expect(Math.abs(farOk.ttfb.p50 - nearOk.ttfb.p50)).toBeLessThan(15);
    expect(nearOk.total.max).toBeLessThan(30);
    expect(farOk.total.min).toBeGreaterThanOrEqual(59);
    expect(far.current.rttMs).toBe(60);
  });

  it('holds a stream connect a round trip and each event half of one, in order, before the stream resolves', async () => {
    const seen: [what: string, atMs: number][] = [];
    const scenario = defineScenario({
      description: 'a stream 60 ms away',
      async run(vu) {
        const started = performance.now();
        await vu.sse('/stream', ({ data }) => seen.push([data, performance.now() - started]));
        seen.push(['resolved', performance.now() - started]);
      },
    });
    const result = await runScenario(scenario, { ...runOptions('stream-rtt'), rttMs: 60 });

    expect(seen.map(([what]) => what)).toEqual(['{"seq":1}', '{"seq":2}', 'resolved']);
    expect(seen[0][1]).toBeGreaterThanOrEqual(89);
    expect(result.summary.endpoints['SSE /stream'].ttfb.min).toBeGreaterThanOrEqual(59);
  });

  it('removes its own oldest logs and none of a scenario whose name starts with its own', async () => {
    const logs = join(dataDir, 'logs');
    mkdirSync(logs, { recursive: true });
    for (let i = 10; i < 40; i++) for (const name of ['edit', 'edit-busy']) writeFileSync(join(logs, `${name}-2026-01-01T00-00-${i}.jsonl`), '');
    const scenario = defineScenario({ description: 'one VU', phases: [{ name: 'one', duration: 1, arrivalRate: 1 }], vu: async () => {} });
    await runScenario(scenario, runOptions('edit'));

    const left = readdirSync(logs);
    expect(left.filter((file) => file.startsWith('edit-busy-'))).toHaveLength(30);
    expect(left).not.toContain('edit-2026-01-01T00-00-10.jsonl');
  });

  it('plays each role once in a short run, reads streams, and adds the app checks', async () => {
    const seen: string[] = [];
    const scenario = defineScenario({
      description: 'roles and a stream',
      phases: [{ name: 'many', duration: 5, arrivalRate: 100 }],
      roles: [
        {
          name: 'listener',
          weight: 9,
          vu: async (vu) => void (await vu.sse('/stream', ({ data }) => seen.push(data))),
        },
        { name: 'caller', weight: 1, vu: async (vu) => void (await vu.http.get('/ok')) },
      ],
    });
    const result = await runScenario(scenario, {
      ...runOptions('short'),
      short: true,
      afterRun: async ({ counters }) => [{ id: 'app', ok: counters['http.requests'] === 2, text: 'two requests' }],
    });

    expect(result.ok).toBe(true);
    expect(seen).toEqual(['{"seq":1}', '{"seq":2}']);
    expect(result.summary.vus.created).toBe(2);
    expect(Object.keys(result.summary.endpoints).sort()).toEqual(['GET /ok', 'SSE /stream']);
    expect(result.summary.checks.at(-1)).toEqual({ id: 'app', ok: true, text: 'two requests' });
    expect(existsSync(baselineFile(dataDir, 'short'))).toBe(false);
  });
});
