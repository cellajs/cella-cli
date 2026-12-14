// review status:unreviewed

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { descriptionHash } from '../../lib/deploy/applied-engine';
import { releaseManifestKey } from '../../lib/deploy/release-archives';
import { fakeConfig } from '../../tests/helpers/fake-config';
import type { InfraContext } from '../shared';

const startJobRun = vi.fn();
const record = vi.fn();
/** The diagnostics bucket: each object's text by its key. */
const bucket = new Map<string, string>();

vi.mock('../../lib/deploy/git-remote', async (original) => ({
  ...(await original<typeof import('../../lib/deploy/git-remote')>()),
  commitRefs: async () => undefined,
}));
vi.mock('../../lib/deploy/main-job', async (original) => ({
  ...(await original<typeof import('../../lib/deploy/main-job')>()),
  findMainJob: async () => 'job-1',
}));
vi.mock('../../lib/scaleway/serverless-jobs', async (original) => ({
  ...(await original<typeof import('../../lib/scaleway/serverless-jobs')>()),
  listJobRuns: async () => [],
  startJobRun: (...args: unknown[]) => startJobRun(...args),
}));
vi.mock('../../lib/deploy/boot-diag', async (original) => ({
  ...(await original<typeof import('../../lib/deploy/boot-diag')>()),
  bootDiagOn: async () => ({
    store: { listRuns: async () => ['run-1'], currentRecord: async () => record() },
    control: {
      send: async ({ input }: { input: { Key: string } }) => {
        const body = bucket.get(input.Key);
        if (body === undefined) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
        return { Body: { transformToString: async () => body } };
      },
    },
    bucket: 'diag',
  }),
}));

const { startBlockedTarget } = await import('./start-deploy');

const context = { appConfig: fakeConfig(), environment: 'production', projectId: 'proj-1' } as InfraContext;
const [release, later] = ['a'.repeat(40), 'b'.repeat(40)];
const [applied, other] = [{ services: { backend: {} } }, { services: { backend: {}, search: {} } }];

beforeEach(() => vi.spyOn(console, 'info').mockImplementation(() => {}));
afterEach(() => {
  vi.restoreAllMocks();
  startJobRun.mockReset();
  bucket.clear();
});

// An apply from a later commit started the older release it had outgrown, which built for minutes and ended apply needed
it.each([
  ['a release built with the applied description', 'apply', 'apply needed', { built: applied, at: later }, true],
  ['a release built with another description', 'apply', 'apply needed', { built: other, at: later }, false],
  ['a release never built, under an apply at its commit', 'apply', 'blocked', { at: release }, true],
  ['a release never built, under an apply at another commit', 'apply', 'blocked', { at: later }, false],
  ['a release never built whose value was stored', 'env', 'blocked', { at: later }, true],
  ['a release that waits for an apply, where a value was stored', 'env', 'apply needed', { built: other, at: later }, false],
] as const)('%s: after %s, last deploy %s', async (_, after, outcome, { at, ...build }, starts) => {
  record.mockReturnValue({ target: release, outcome, startedAt: '2026-12-11T20:37:25.000Z' });
  const imageDigest = `sha256:${'3'.repeat(64)}`;
  bucket.set(
    'control/production/applied.json',
    JSON.stringify({ descriptionHash: descriptionHash(applied), imageDigest, commit: at, appliedAt: '' }),
  );
  if ('built' in build) bucket.set(releaseManifestKey(release), JSON.stringify({ release, images: {}, describes: build.built }));

  await expect(startBlockedTarget(context, { accessKey: 'SCW', secretKey: 'key' }, after)).resolves.toBe(starts);
  expect(startJobRun).toHaveBeenCalledTimes(starts ? 1 : 0);
});
