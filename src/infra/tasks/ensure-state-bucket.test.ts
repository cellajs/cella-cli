// review status:unreviewed

import { describe, expect, it, vi } from 'vitest';
import { ensureBucket, hardenStateBucket, requireBucketInProject } from './ensure-state-bucket';

/** An S3 client whose HEAD answers 200 or throws with this status, and whose CREATE answers 200 or throws an error of this name. */
function makeS3(head: number, create?: 200 | string) {
  const send = async (cmd: { constructor: { name: string } }) => {
    if (cmd.constructor.name === 'HeadBucketCommand') {
      if (head === 200) return {};
      throw Object.assign(new Error('head error'), { $metadata: { httpStatusCode: head } });
    }
    if (create === 200) return {};
    throw Object.assign(new Error(create), { name: create });
  };
  return { send } as never;
}

describe('ensureBucket', () => {
  it.each([
    { head: 200, create: undefined, result: 'exists' },
    { head: 404, create: 200, result: 'created' },
    // A redirect on a stale region.
    { head: 301, create: 200, result: 'created' },
    // HEAD 403 is ambiguous: CREATE decides.
    { head: 403, create: 'BucketAlreadyOwnedByYou', result: 'exists' },
    { head: 403, create: 'BucketAlreadyExists', result: 'exists' },
    { head: 404, create: 'BucketAlreadyExists', result: /taken by another account/ },
    { head: 500, create: undefined, result: /head error/ },
  ] as const)('HEAD $head, CREATE $create: $result', async ({ head, create, result }) => {
    const outcome = ensureBucket(makeS3(head, create), 'cella-pulumi-state');
    if (typeof result === 'string') await expect(outcome).resolves.toBe(result);
    else await expect(outcome).rejects.toThrow(result);
  });
});

describe('hardenStateBucket', () => {
  /** Mock client resolving every command but `failWith`, which throws with its status. */
  const hardenClient = (failWith?: { command: string; status: number }) => {
    const send = vi.fn(async (cmd: { constructor: { name: string } }) => {
      if (failWith && cmd.constructor.name === failWith.command) {
        throw Object.assign(new Error('hard failure'), { $metadata: { httpStatusCode: failWith.status } });
      }
      return {};
    });
    return { send } as any;
  };

  it('enables versioning and AES256 default encryption with the expected shapes', async () => {
    const s3 = hardenClient();
    await hardenStateBucket(s3, 'cella-pulumi-state', () => {});
    const [versioning, encryption, lifecycle] = s3.send.mock.calls.map((c: [{ input: unknown }]) => c[0].input);
    expect(versioning).toMatchObject({ VersioningConfiguration: { Status: 'Enabled' } });
    expect(encryption).toMatchObject({
      ServerSideEncryptionConfiguration: {
        Rules: [{ ApplyServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }],
      },
    });
    expect(lifecycle).toMatchObject({
      LifecycleConfiguration: {
        Rules: [{ NoncurrentVersionExpiration: { NoncurrentDays: 90 } }, { Expiration: { ExpiredObjectDeleteMarker: true } }],
      },
    });
  });

  it('rethrows non-403 errors', async () => {
    const s3 = hardenClient({ command: 'PutBucketEncryptionCommand', status: 500 });
    await expect(hardenStateBucket(s3, 'cella-pulumi-state', () => {})).rejects.toThrow(/hard failure/);
  });
});

describe('requireBucketInProject', () => {
  const listClient = (ownerId: string, buckets: string[]) =>
    ({ send: async () => ({ Owner: { ID: ownerId }, Buckets: buckets.map((Name) => ({ Name })) }) }) as never;

  it('passes when the bucket is visible in the expected project', async () => {
    await expect(
      requireBucketInProject(listClient('proj-a:proj-a', ['cella-pulumi-state']), 'cella-pulumi-state', 'proj-a'),
    ).resolves.toBeUndefined();
  });

  it('fails when the key operates in another project', async () => {
    await expect(
      requireBucketInProject(listClient('org-default:org-default', ['cella-pulumi-state']), 'cella-pulumi-state', 'proj-a'),
    ).rejects.toThrow(/preferred project/);
  });

  it('fails when the bucket is not visible from the expected project', async () => {
    await expect(requireBucketInProject(listClient('proj-a:proj-a', ['other-bucket']), 'cella-pulumi-state', 'proj-a')).rejects.toThrow(
      /not visible/,
    );
  });
});
