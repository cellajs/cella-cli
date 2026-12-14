// review status:unreviewed

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appDescription } from '../lib/deploy/app-description';
import { type EngineStamp, readEngineStamp } from '../lib/deploy/applied-engine';
import type { LiveRecord } from '../lib/deploy/live-record';
import type { RunConfig } from '../lib/deploy/run-config';
import type { RunRecord } from '../lib/deploy/run-record';
import type { ServiceName } from '../lib/description/schema';
import type { MachineRole } from '../lib/machine-roles';
import { ExitCodeError } from '../lib/utils/errors';
import { buildRelease } from './build-release';
import { takeLinksOff } from './clear-machine-links';
import { composeEnv, writeEnvFiles } from './compose-env';
import type { DeployEnv } from './deploy-env';
import { type DeployOptions, deployFailureHint, parseDeployArgs, runDeploy } from './deploy-run';
import { bootAccounts, holdLease, leftovers, readLive, writeRunRecord } from './deploy-state';
import { publishEntryFiles } from './frontend-assets';
import { refreshGeoip } from './geoip-refresh';
import { smokeTest } from './smoke';
import { switchToRelease } from './switch-machines';

vi.mock('./deploy-state', () => ({ holdLease: vi.fn(), readLive: vi.fn(), leftovers: vi.fn(), bootAccounts: vi.fn(), writeRunRecord: vi.fn() }));
vi.mock('./compose-env', () => ({ composeEnv: vi.fn(), writeEnvFiles: vi.fn() }));
vi.mock('./build-release', () => ({ buildRelease: vi.fn() }));
vi.mock('./geoip-refresh', () => ({ refreshGeoip: vi.fn() }));
vi.mock('./switch-machines', () => ({ switchToRelease: vi.fn() }));
vi.mock('./clear-machine-links', () => ({ takeLinksOff: vi.fn() }));
vi.mock('./frontend-assets', () => ({ publishEntryFiles: vi.fn() }));
vi.mock('./smoke', () => ({ smokeTest: vi.fn() }));
vi.mock('../lib/deploy/app-description', () => ({ appDescription: vi.fn() }));
vi.mock('../lib/deploy/applied-engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/deploy/applied-engine')>()),
  readEngineStamp: vi.fn(),
}));

const testSha = 'abc1230000000000000000000000000000000000';
const description = 'd'.repeat(64);

// runDeploy reads only these of the run's config; every step that reads more is mocked.
const run = { mode: 'production', region: 'fr-par', naming: { bootDiagBucket: 'cella-boot-diag' } } as RunConfig;

/** Cella-shaped deploy env table. */
const deployEnv: DeployEnv = {
  stack: 'production',
  region: 'fr-par',
  frontendBucket: 'cella-frontend',
  diagBucket: 'cella-boot-diag',
  enabledServices: [
    { service: 'backend', publicUrl: 'https://www.cellajs.com/api', healthUrl: 'https://www.cellajs.com/api' },
    { service: 'cdc' },
    { service: 'frontend', publicUrl: 'https://www.cellajs.com', healthUrl: 'https://www.cellajs.com' },
  ],
  buildImages: [{ service: 'backend', dockerfile: 'Dockerfile', target: 'backend' }],
  primaryRole: 'backend',
  apexUrl: 'https://cellajs.com',
};

const role = (name: ServiceName, primary = false): MachineRole => ({
  role: name,
  services: [],
  pools: [],
  strategy: 'start-first',
  drainSeconds: 0,
  primary,
});
const roles = [role('backend', true), role('cdc'), role('frontend')];
const serving = (commit: string, retry = 0, rotation = 0): LiveRecord => ({
  schemaVersion: 1,
  roles: Object.fromEntries(roles.map((r, index) => [r.role, { slot: 'a', machine: `srv-${index}`, commit, retry, rotation }])),
});

/** Every step and read the deploy makes succeeds, each named in `ops` as it runs; a case changes what its options name. */
function arrange(
  opts: {
    live?: LiveRecord;
    rotation?: number;
    switchFails?: boolean;
    leaseLost?: boolean;
    stamp?: EngineStamp | null;
    description?: string | null;
    describes?: Record<string, unknown>;
    leftovers?: string[];
  } = {},
) {
  const ops: string[] = [];
  const records: Array<{ record: RunRecord; log: string }> = [];
  const op = (name: string) => async (): Promise<undefined> => {
    ops.push(name);
    return undefined;
  };
  vi.mocked(holdLease).mockImplementation(async () => {
    ops.push('lease:acquire:deploy');
    return { release: op('lease:release'), lost: opts.leaseLost === true };
  });
  vi.mocked(readLive).mockImplementation(async () => {
    ops.push('live:read');
    return { roles, record: opts.live ?? { schemaVersion: 1, roles: {} }, rotation: opts.rotation ?? 0 };
  });
  vi.mocked(leftovers).mockResolvedValue(opts.leftovers ?? []);
  vi.mocked(readEngineStamp).mockReturnValue(opts.stamp === null ? undefined : (opts.stamp ?? { mode: 'production', descriptionHash: description }));
  vi.mocked(appDescription).mockResolvedValue({ services: { backend: {} } });
  vi.mocked(composeEnv).mockImplementation(async () => {
    ops.push('task:compose-env');
    return { backend: '' };
  });
  vi.mocked(buildRelease).mockImplementation(async () => {
    ops.push('task:build-release');
    return {
      release: testSha,
      images: {},
      ...(opts.description === null ? {} : { description: opts.description ?? description }),
      ...(opts.describes ? { describes: opts.describes } : {}),
    };
  });
  vi.mocked(writeEnvFiles).mockImplementation(async () => {
    ops.push('task:write-env');
    return [{ service: 'backend', env: 'env/backend.env', bootAccount: 'boot-diag/backend-boot.log' }];
  });
  vi.mocked(refreshGeoip).mockImplementation(op('task:geoip-refresh'));
  vi.mocked(switchToRelease).mockImplementation(async (_run, request) => {
    ops.push(`switch:${request.pending.join(',')}`);
    request.switched.push({ role: 'backend', slot: 'b', machine: 'srv-new' });
    if (opts.switchFails) throw new Error('frontend: it did not serve within 480 s on slot b');
  });
  vi.mocked(takeLinksOff).mockImplementation(async (_run, { wait }) => {
    ops.push(`task:clear-machine-links${wait ? '' : ':no-wait'}`);
  });
  vi.mocked(publishEntryFiles).mockImplementation(op('publish-entry'));
  vi.mocked(smokeTest).mockImplementation(op('task:smoke'));
  vi.mocked(bootAccounts).mockImplementation(async (_run, envs) => {
    ops.push(`boot-diag:${envs.length}`);
    return [{ service: 'backend', key: 'backend-20261025T200000Z-boot.log', failed: true }, { service: 'cdc' }];
  });
  vi.mocked(writeRunRecord).mockImplementation(async (_run, record, log) => {
    ops.push('record');
    records.push({ record, log });
  });
  return { ops, records };
}

const baseOpts: DeployOptions = { mode: 'production', sha: testSha, retry: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe('parseDeployArgs', () => {
  it('parses flags and refuses non-pinned tags', () => {
    expect(parseDeployArgs(['--mode', 'staging', '--sha', 'abc', '--retry', '2'])).toEqual({ mode: 'staging', sha: 'abc', retry: 2, run: undefined });
    expect(parseDeployArgs(['--mode', 'staging', '--sha', 'abc']).retry).toBe(0);
    expect(() => parseDeployArgs(['--mode', 'staging', '--sha', 'latest'])).toThrow(/non-pinned/);
    expect(() => parseDeployArgs(['--mode', 'staging'])).toThrow(/Usage/);
  });
});

describe('runDeploy sequencing', () => {
  it('refreshes GeoIP data before the switch when a public bucket exists, and shrugs off a failure', async () => {
    const withBucket = { ...deployEnv, publicBucket: 'cella-public' };
    const failing = arrange();
    vi.mocked(refreshGeoip).mockRejectedValue(new Error('db-ip down'));
    await runDeploy(baseOpts, run, withBucket);
    expect(failing.ops.some((op) => op.startsWith('switch:'))).toBe(true);
    const ok = arrange();
    await runDeploy(baseOpts, run, withBucket);
    expect(ok.ops.indexOf('task:geoip-refresh')).toBeLessThan(ok.ops.indexOf('switch:backend,cdc,frontend'));
  });

  it('switches the roles the live record says do not serve the target, under the retry counter and the rotation', async () => {
    const live = serving('b'.repeat(40));
    live.roles.backend = { slot: 'b', machine: 'srv-9', commit: testSha, retry: 0, rotation: 3 };
    arrange({ live, rotation: 3 });
    await runDeploy(baseOpts, run, deployEnv);
    const request = vi.mocked(switchToRelease).mock.calls[0]?.[1];
    expect(request?.pending).toEqual(['cdc', 'frontend']);
    expect(request?.target).toEqual({ sha: testSha, retry: 0, rotation: 3 });
  });

  it('names the release’s boot accounts in the record, releases the lease, and skips publish when a switch fails', async () => {
    const { ops, records } = arrange({ switchFails: true });
    await expect(runDeploy(baseOpts, run, deployEnv)).rejects.toThrow(/did not serve/);
    expect(records.at(-1)?.record.boot).toEqual([{ service: 'backend', key: 'backend-20261025T200000Z-boot.log', failed: true }, { service: 'cdc' }]);
    expect(ops).not.toContain('publish-entry');
    // No env file outlives the run, and the machine that switched loses its links.
    expect(ops.slice(-3)).toEqual(['task:clear-machine-links:no-wait', 'lease:release', 'record']);
    expect(vi.mocked(takeLinksOff).mock.calls.at(-1)?.[1].machines).toEqual([{ role: 'backend', machine: 'srv-new' }]);
  });

  it('a frontend-less registry (no frontend bucket) builds no frontend and publishes no entry file', async () => {
    const { ops } = arrange();
    await runDeploy(baseOpts, run, { ...deployEnv, frontendBucket: undefined });
    expect(vi.mocked(buildRelease).mock.calls[0]?.[1].distDir).toBeUndefined();
    expect(ops).not.toContain('publish-entry');
    expect(ops).toContain('task:smoke');
    expect(ops.slice(-2)).toEqual(['lease:release', 'record']);
  });

  it('must not change anything once another run took its lease: the next step stops the run', async () => {
    const { ops } = arrange({ leaseLost: true });
    await expect(runDeploy(baseOpts, run, deployEnv)).rejects.toThrow(/no longer holds the lease/);
    expect(ops.some((op) => op.startsWith('switch:'))).toBe(false);
  });
});

describe('the same deploy twice', () => {
  it('changes nothing when every role serves the target under the same retry counter and rotation: no build, no machine', async () => {
    const { ops, records } = arrange({ live: serving(testSha) });
    await runDeploy(baseOpts, run, deployEnv);
    expect(ops.filter((op) => op.startsWith('task:') || op.startsWith('switch:'))).toEqual([]);
    expect(records.at(-1)?.record.outcome).toBe('unchanged');
  });

  it('runs the steps after the switch again when an earlier run of the target stopped after its switch: no machine is booted', async () => {
    const { ops, records } = arrange({ live: serving(testSha), leftovers: ['the published index.html'] });
    await runDeploy(baseOpts, run, deployEnv);
    expect(vi.mocked(switchToRelease).mock.calls[0]?.[1].pending).toEqual([]);
    expect(ops).toContain('publish-entry');
    expect(ops).toContain('task:smoke');
    expect(records.at(-1)?.record.outcome).toBe('deployed');
  });

  it('replaces every machine of the live commit after a raised retry counter or a rotation', async () => {
    for (const [opts, arranged] of [
      [{ ...baseOpts, retry: 1 }, { live: serving(testSha) }],
      [baseOpts, { live: serving(testSha), rotation: 1 }],
    ] as const) {
      vi.clearAllMocks();
      const { records } = arrange(arranged);
      await runDeploy(opts, run, deployEnv);
      expect(vi.mocked(switchToRelease).mock.calls[0]?.[1].pending).toEqual(['backend', 'cdc', 'frontend']);
      expect(records.at(-1)?.record.outcome).toBe('deployed');
    }
  });
});

describe('the run record', () => {
  it('keeps every step with its duration, and ends deployed', async () => {
    const { records, ops } = arrange();
    await runDeploy({ ...baseOpts, run: 'run-1' }, run, deployEnv);
    const written = records.at(-1);
    expect(written?.record).toMatchObject({ run: 'run-1', environment: 'production', target: testSha, outcome: 'deployed' });
    expect(written?.record.failedStep).toBeUndefined();
    expect(written?.record.steps.map((step) => step.title)).toContain('Switch machines');
    expect(written?.log).toContain('[deploy] Smoke tests: ok');
    expect(ops.at(-1)).toBe('record');
    // Written as the run goes too: a run killed at the job's limit leaves the steps it got through.
    expect(records.some(({ record }) => record.outcome === 'running' && record.steps.some((step) => step.title === 'Switch machines'))).toBe(true);
  });

  it('is written when the deploy fails too, naming the step and the error', async () => {
    const { records } = arrange({ switchFails: true });
    await expect(runDeploy(baseOpts, run, deployEnv)).rejects.toThrow(/did not serve/);
    expect(records.at(-1)?.record).toMatchObject({ outcome: 'failed', failedStep: 'Switch machines' });
    expect(records.at(-1)?.log).toContain('[deploy] Switch machines: failed');
  });

  it('ends blocked, not failed, when a required runtime value is missing, before any machine exists, the builder included', async () => {
    const { records, ops } = arrange();
    vi.mocked(composeEnv).mockRejectedValue(new ExitCodeError('Blocked: required runtime values are not set', 2));
    await expect(runDeploy(baseOpts, run, deployEnv)).rejects.toThrow(/not set/);
    expect(records.at(-1)?.record).toMatchObject({ outcome: 'blocked', failedStep: 'Check runtime secrets' });
    expect(ops.some((op) => op.startsWith('task:build-release') || op.startsWith('switch:'))).toBe(false);
  });

  it('ends "apply needed", exit 2, before any build for a run outside the engine image or one built for another environment', async () => {
    for (const stamp of [null, { mode: 'staging', descriptionHash: description }]) {
      vi.clearAllMocks();
      const { records, ops } = arrange({ stamp });
      const error = await runDeploy(baseOpts, run, deployEnv).catch((err: unknown) => err);
      expect((error as ExitCodeError).exitCode).toBe(2);
      expect(records.at(-1)?.record).toMatchObject({ outcome: 'apply needed', failedStep: 'Check the engine' });
      expect(records.at(-1)?.record.error).toMatch(/^apply needed: /);
      expect(ops.some((op) => op.startsWith('task:'))).toBe(false);
      expect(deployFailureHint(error, 'production')).toMatchObject({ command: 'pnpm cella infra apply --mode production' });
    }
  });

  it('ends "apply needed", exit 2, before any env file is written, for a target whose description differs or is missing', async () => {
    const differs = arrange({ description: 'e'.repeat(64) });
    const error = await runDeploy(baseOpts, run, deployEnv).catch((err: unknown) => err);
    expect((error as ExitCodeError).exitCode).toBe(2);
    expect(differs.records.at(-1)?.record).toMatchObject({ outcome: 'apply needed', failedStep: 'Check the description' });
    expect(differs.records.at(-1)?.record.error).toMatch(/^apply needed: /);
    expect(differs.ops).not.toContain('task:write-env');
    expect(deployFailureHint(error, 'production')).toMatchObject({ command: 'pnpm cella infra apply --mode production' });

    // A builder that reported the description beside its hash: the error names what the target changes.
    const named = arrange({ description: 'e'.repeat(64), describes: { services: { backend: {}, search: {} } } });
    await runDeploy(baseOpts, run, deployEnv).catch(() => undefined);
    expect(named.records.at(-1)?.record.error).toMatch(/changes the infrastructure: services\.search added; an apply from a checkout at it/);

    // A commit older than the applied engine reports none, and no apply deploys it.
    const predates = arrange({ description: null });
    const older = await runDeploy(baseOpts, run, deployEnv).catch((err: unknown) => err);
    expect(predates.records.at(-1)?.record).toMatchObject({ outcome: 'apply needed', failedStep: 'Check the description' });
    expect(deployFailureHint(older, 'production')).toEqual({
      description: expect.stringContaining('pin a newer release in cella/infra/environments, or roll forward'),
    });
  });

  it('must not fail a deploy whose record cannot be written', async () => {
    arrange();
    vi.mocked(writeRunRecord).mockRejectedValue(new Error('bucket refused'));
    await expect(runDeploy(baseOpts, run, deployEnv)).resolves.toBeUndefined();
  });
});

describe('deployFailureHint', () => {
  it('names the step it stopped at, and points at the boot accounts only once machines booted', async () => {
    arrange();
    vi.mocked(buildRelease).mockRejectedValue(new Error('the builder failed'));
    const buildError = await runDeploy(baseOpts, run, deployEnv).catch((err: unknown) => err);
    expect(deployFailureHint(buildError, 'staging')).toEqual({
      description: 'It stopped at "Build the release". Re-running is safe: the live record says what serves.',
    });

    arrange({ switchFails: true });
    const switchError = await runDeploy(baseOpts, run, deployEnv).catch((err: unknown) => err);
    expect(deployFailureHint(switchError, 'staging')).toMatchObject({
      description: expect.stringContaining('"Switch machines"'),
      command: 'pnpm cella infra logs --mode staging',
    });
  });
});
