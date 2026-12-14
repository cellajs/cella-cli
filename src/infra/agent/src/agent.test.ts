// review:unreviewed

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runAgent } from './agent';
import { boot } from './boot';
import { mustExec } from './exec';
import { type AgentState, healthAnswer, serveHealth } from './health';
import { type Manifest, readManifest } from './manifest';
import { supportedImageContract } from './plan';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));
vi.mock('./boot', async (importOriginal) => ({ ...(await importOriginal<typeof import('./boot')>()), boot: vi.fn() }));
vi.mock('./exec', async (importOriginal) => ({ ...(await importOriginal<typeof import('./exec')>()), mustExec: vi.fn() }));
vi.mock('./health', async (importOriginal) => ({ ...(await importOriginal<typeof import('./health')>()), serveHealth: vi.fn() }));
vi.mock('./manifest', () => ({ readManifest: vi.fn() }));

const release = 'c'.repeat(40);
const up = { status: 204, version: release };

describe("the agent's answer to the load balancer", () => {
  it('is 200 only while the release booted, the machine is not draining, and the service serves this release', () => {
    expect(healthAnswer({ booted: true, draining: false }, up, release)).toBe(200);
    expect(healthAnswer({ booted: true, draining: false }, { status: 200, version: release }, release)).toBe(200);
    // Not booted yet, or a boot that failed: the new machine takes no traffic.
    expect(healthAnswer({ booted: false, draining: false }, up, release)).toBe(503);
    // Draining: the old machine leaves the pool while the service still answers.
    expect(healthAnswer({ booted: true, draining: true }, up, release)).toBe(503);
    // Another release on the port, a failing service, or none at all.
    expect(healthAnswer({ booted: true, draining: false }, { status: 204, version: 'o'.repeat(40) }, release)).toBe(503);
    expect(healthAnswer({ booted: true, draining: false }, { status: 503, version: release }, release)).toBe(503);
    expect(healthAnswer({ booted: true, draining: false }, { status: 0 }, release)).toBe(503);
  });
});

const planPath = join(mkdtempSync(join(tmpdir(), 'agent-')), 'boot-plan.json');
const link = (object: string) => `https://app-boot-diag.s3.nl-ams.scw.cloud/${object}?X-Amz-Expires=900&X-Amz-Signature=${'f'.repeat(64)}`;

/** The agent's modules answer as given: each read takes the next manifest, the last one again once they run out. */
function arrange(manifests: Array<Manifest | Error>, opts: { drainSeconds: number; bootFails?: boolean }) {
  const ops: string[] = [];
  let read = 0;
  let state: (() => AgentState) | undefined;
  writeFileSync(
    planPath,
    JSON.stringify({
      schemaVersion: 3,
      service: 'backend',
      profile: 'backend',
      services: ['backend'],
      releaseSha: release,
      imageContract: supportedImageContract,
      links: { env: link('env/backend.env'), bootAccount: link('boot-diag/backend-20261103T120000Z-boot.log'), archives: [] },
      bootDiagnostics: { logFile: '/var/log/infra-boot.log' },
      docker: { composeFile: '/opt/app/compose.yml' },
      agent: { ports: [], drainSeconds: opts.drainSeconds },
      timeouts: { privateNetworkSeconds: 5, fetchAttempts: 1, fetchRetrySeconds: 1, composeWaitSeconds: 240 },
    }),
  );
  vi.mocked(boot).mockImplementation(async () => {
    ops.push('boot');
    if (opts.bootFails) throw new Error('compose up failed');
  });
  vi.mocked(readManifest).mockImplementation(async () => {
    const next = manifests[Math.min(read++, manifests.length - 1)];
    if (!next || next instanceof Error) throw next ?? new Error('none');
    return next;
  });
  vi.mocked(mustExec).mockImplementation(async (_exec, _command, args) => {
    if (args.includes('stop')) ops.push('stop');
    return { code: 0, stdout: '', stderr: '' };
  });
  vi.mocked(serveHealth).mockImplementation((health) => {
    state = health.state;
    ops.push('serve');
    return { close: async () => {} };
  });
  vi.mocked(sleep).mockImplementation(async (ms) => {
    ops.push(`sleep ${ms}`);
  });
  return { ops, state: () => state?.() };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

const manifest = (drain: boolean): Manifest => ({ role: 'backend', release, drain });

describe("the agent's life", () => {
  it('answers before it boots, and on a drain order answers 503, keeps connections for the drain seconds, then stops the containers', async () => {
    const { ops, state } = arrange([manifest(false), manifest(false), new Error('metadata busy'), manifest(true)], { drainSeconds: 10 });
    const end = await runAgent(planPath);
    expect(ops).toEqual(['serve', 'boot', 'sleep 2000', 'sleep 2000', 'sleep 2000', 'sleep 10000', 'stop']);
    expect(end).toEqual({ booted: true, draining: true });
    expect(state()).toEqual({ booted: true, draining: true });
  });

  it('starts nothing on a machine whose manifest already says drain, as after a reboot of a drained machine', async () => {
    const { ops } = arrange([manifest(true)], { drainSeconds: 5 });
    expect(await runAgent(planPath)).toEqual({ booted: false, draining: true });
    expect(ops).toEqual(['serve', 'sleep 5000', 'stop']);
  });

  it('keeps answering 503 after a failed boot, until the deploy deletes the machine', async () => {
    arrange([manifest(false), manifest(false), manifest(false), manifest(true)], { drainSeconds: 0, bootFails: true });
    expect(await runAgent(planPath)).toEqual({ booted: false, draining: true });
  });
});
