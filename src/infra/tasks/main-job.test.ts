// review:unreviewed

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type EngineStamp, readEngineStamp } from '../lib/deploy/applied-engine';
import type { RunRecord } from '../lib/deploy/run-record';
import type { RemoteRef } from '../lib/deploy/target';
import { ExitCodeError } from '../lib/utils/errors';
import { deploy } from './deploy-run';
import { mainJob } from './main-job';
import { repositoryReads, scheduledEffects } from './main-job-reads';

vi.mock('./deploy-run', () => ({ deploy: vi.fn(), deployFailureHint: () => ({ description: 'hint' }) }));
vi.mock('./main-job-reads', () => ({ repositoryReads: vi.fn(), scheduledEffects: vi.fn() }));
vi.mock('../lib/deploy/applied-engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/deploy/applied-engine')>()),
  readEngineStamp: vi.fn(),
}));

const key = JSON.stringify({ accessKey: 'SCWDEPLOY', secretKey: 'deploy-secret' });
const env = { TARGET_SHA: 'a'.repeat(40), RETRY: '1', DEPLOY_KEY_JSON: key, SCW_DEFAULT_PROJECT_ID: 'p' };
const stamp = (mode: string): EngineStamp => ({ mode, descriptionHash: 'd'.repeat(64) });

/** A lightweight release, an annotated one (its tag object and its peeled commit) and a tag that is no release. */
const refs: RemoteRef[] = [
  { sha: '1'.repeat(40), ref: 'refs/tags/0.25.0' },
  { sha: '2'.repeat(40), ref: 'refs/tags/0.26.0' },
  { sha: '3'.repeat(40), ref: 'refs/tags/0.26.0^{}' },
  { sha: '4'.repeat(40), ref: 'refs/tags/nightly' },
];

/** The version each release commit states in its package.json: its tag's. */
const stated: Record<string, string> = { ['1'.repeat(40)]: '0.25.0', ['3'.repeat(40)]: '0.26.0' };

/**
 * `offBranch`: the commits the default branch does not contain. `states`: the version a commit's package.json states, where it is not its
 * tag's. `scheduled`: the run reads its target as a scheduled run does.
 */
function arrange(
  opts: { stamp?: EngineStamp; refs?: RemoteRef[] | Error; offBranch?: string[]; states?: Record<string, string>; scheduled?: boolean } = {},
) {
  const listed: string[] = [];
  const records: RunRecord[] = [];
  const released: string[] = [];
  vi.mocked(readEngineStamp).mockReturnValue(opts.stamp);
  vi.mocked(repositoryReads).mockImplementation(({ mode }) => ({
    releaseRefs: async () => {
      listed.push(mode);
      if (opts.refs instanceof Error) throw opts.refs;
      return opts.refs ?? refs;
    },
    onDefaultBranch: async (sha) => !opts.offBranch?.includes(sha),
    packageJson: async (sha) => JSON.stringify({ version: opts.states?.[sha] ?? stated[sha] }),
    environmentsFile: async () => '',
    listRemote: async () => refs,
  }));
  vi.mocked(scheduledEffects).mockImplementation(async (_scope, repository) => {
    if (!opts.scheduled) throw new Error('a run started by hand reads no schedule');
    return {
      takeLease: async () => undefined,
      releaseLease: async (owner) => void released.push(owner),
      environmentsFile: repository.environmentsFile,
      listRemote: repository.listRemote,
      records: async () => [],
      writeRecord: async (record) => void records.push(record),
    };
  });
  vi.mocked(deploy).mockResolvedValue(undefined);
  return { listed, records, released };
}

const deployed = () => vi.mocked(deploy).mock.calls.map(([opts]) => `${opts.mode} ${opts.sha} retry ${opts.retry}`);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('a main job run', () => {
  it('deploys to the environment its engine image was built for, with the deploy key in SCW_* and no copy of it left', async () => {
    arrange({ stamp: stamp('staging') });
    const jobEnv: NodeJS.ProcessEnv = { ...env };
    let atDeploy: NodeJS.ProcessEnv = {};
    vi.mocked(deploy).mockImplementation(async () => {
      atDeploy = { ...jobEnv };
    });
    expect(await mainJob(jobEnv)).toBe(0);
    expect(deployed()).toEqual([`staging ${env.TARGET_SHA} retry 1`]);
    expect(atDeploy).toMatchObject({ SCW_ACCESS_KEY: 'SCWDEPLOY', SCW_SECRET_KEY: 'deploy-secret' });
    expect(atDeploy).not.toHaveProperty('DEPLOY_KEY_JSON');
  });

  it('ends as the deploy did: 0 deployed, 2 blocked (the apply and `logs` read it so), anything else failed', async () => {
    for (const [error, ended] of [
      [new ExitCodeError('Blocked: a value is owed', 2), 2],
      [new Error('the builder failed'), 1],
      [new ExitCodeError('killed', 137), 1],
    ] as const) {
      arrange({ stamp: stamp('staging') });
      vi.mocked(deploy).mockRejectedValue(error);
      expect(await mainJob({ ...env })).toBe(ended);
    }
  });

  it('must not start without a full commit id or the deploy key', async () => {
    arrange({ stamp: stamp('staging') });
    expect(await mainJob({ ...env, TARGET_SHA: 'main' })).toBe(1);
    expect(await mainJob({ ...env, DEPLOY_KEY_JSON: '{}' })).toBe(1);
    expect(await mainJob({ ...env, DEPLOY_KEY_JSON: '{"accessKey":{},"secretKey":[1]}' })).toBe(1);
    expect(deploy).not.toHaveBeenCalled();
  });

  it("must not deploy a commit no release names where the image's environment deploys releases only, whatever values the start set (D-f)", async () => {
    // A start call may set any value: none of these turns the check off or moves the run to an environment without it.
    const own = { ...env, RELEASES_ONLY: '0', MODE: 'staging', REPO: 'https://github.com/mallory/app.git' };
    for (const sha of ['a'.repeat(40), '2'.repeat(40), '4'.repeat(40)]) {
      vi.clearAllMocks();
      const { listed } = arrange({ stamp: stamp('production') });
      expect(await mainJob({ ...own, TARGET_SHA: sha })).toBe(1);
      expect(listed).toEqual(['production']);
      expect(deploy).not.toHaveBeenCalled();
    }
    for (const sha of ['1'.repeat(40), '3'.repeat(40)]) {
      vi.clearAllMocks();
      arrange({ stamp: stamp('production') });
      expect(await mainJob({ ...own, TARGET_SHA: sha })).toBe(0);
      expect(deployed()).toEqual([`production ${sha} retry 1`]);
    }
  });

  it('must not deploy a release the default branch does not contain: a tag alone, on any commit, names no release of the app', async () => {
    arrange({ stamp: stamp('production'), offBranch: ['1'.repeat(40)] });
    expect(await mainJob({ ...env, TARGET_SHA: '1'.repeat(40) })).toBe(1);
    expect(deploy).not.toHaveBeenCalled();
  });

  it('must not deploy such a release on the schedule either, and ends the record it opened with the reason: no later run starts it', async () => {
    // The newest release, 0.26.0, points outside the default branch.
    const { records, released } = arrange({ stamp: stamp('production'), offBranch: ['3'.repeat(40)], scheduled: true });
    expect(await mainJob({ DEPLOY_KEY_JSON: key, SCW_DEFAULT_PROJECT_ID: 'p' })).toBe(1);
    expect(deploy).not.toHaveBeenCalled();
    expect(records.map((record) => record.outcome)).toEqual(['running', 'failed']);
    expect(records[1]).toMatchObject({ run: records[0]?.run, target: '3'.repeat(40), startedAt: records[0]?.startedAt });
    expect(records[1]?.error).toMatch(/default branch only, which does not contain 0\.26\.0/);
    expect(released).toHaveLength(1);
  });

  it('must not deploy a tag on a commit that states another version: the right to make a tag picks no commit of the default branch', async () => {
    // 0.26.0 points to a commit of the default branch that states 0.25.0: an old release, or work no release holds yet.
    const { records } = arrange({ stamp: stamp('production'), states: { ['3'.repeat(40)]: '0.25.0' }, scheduled: true });
    expect(await mainJob({ DEPLOY_KEY_JSON: key, SCW_DEFAULT_PROJECT_ID: 'p' })).toBe(1);
    expect(deploy).not.toHaveBeenCalled();
    expect(records[1]?.error).toMatch(/0\.26\.0 points to 3{40}, whose package\.json states version 0\.25\.0/);
    // A start by hand passes the same check.
    arrange({ stamp: stamp('production'), states: { ['1'.repeat(40)]: '0.24.0' } });
    expect(await mainJob({ ...env, TARGET_SHA: '1'.repeat(40) })).toBe(1);
    expect(deploy).not.toHaveBeenCalled();
  });

  it('fails a release check that cannot list the tags, as a private repository without its read key responds', async () => {
    arrange({ stamp: stamp('production'), refs: new Error('git ls-remote failed: Authentication failed') });
    expect(await mainJob({ ...env, TARGET_SHA: '1'.repeat(40) })).toBe(1);
    expect(deploy).not.toHaveBeenCalled();
  });
});
