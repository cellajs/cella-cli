// review:unreviewed

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type HostPaths, hostPaths, lockHolder, withHostLock } from './state';

// This machine's folder for the app is a new temporary folder each time a case asks for it.
vi.mock('../lib/utils/paths', async (importOriginal) => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  return { ...(await importOriginal<typeof import('../lib/utils/paths')>()), machineDir: () => mkdtempSync(join(tmpdir(), 'host-state-')) };
});

/** Above every system's pid limit, so no process holds it. */
const gonePid = 2 ** 30;

describe('withHostLock', () => {
  let paths: HostPaths;
  beforeEach(() => {
    paths = hostPaths('app');
    mkdirSync(paths.dir);
  });
  afterEach(() => rmSync(dirname(paths.dir), { recursive: true, force: true }));

  it("refuses while a live deploy holds the lock, and leaves that deploy's lock", async () => {
    const second = vi.fn(async () => 'done');
    await withHostLock(paths, async () => {
      await expect(withHostLock(paths, second)).rejects.toThrow(String(process.pid));
      expect(lockHolder(paths.lock)).toBe(process.pid);
    });
    expect(second).not.toHaveBeenCalled();
  });

  it.each([
    ['whose process is gone', `${gonePid}\n`],
    // A power loss leaves the file, and after the reboot its pid may name any process
    ['of a live pid written in another boot', `${process.pid} another-boot\n`],
  ])('takes over a lock %s', async (_, stale) => {
    writeFileSync(paths.lock, stale);
    await expect(withHostLock(paths, async () => lockHolder(paths.lock))).resolves.toBe(process.pid);
    expect(existsSync(paths.lock)).toBe(false);
  });

  it('removes the lock after the work throws', async () => {
    await expect(
      withHostLock(paths, async () => {
        throw new Error('the deploy failed');
      }),
    ).rejects.toThrow('the deploy failed');
    expect(existsSync(paths.lock)).toBe(false);
  });
});
