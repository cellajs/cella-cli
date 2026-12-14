// review status:unreviewed

import { describe, expect, it, vi } from 'vitest';

const spawnSync = vi.fn();
vi.mock('node:child_process', () => ({ spawnSync: (...args: unknown[]) => spawnSync(...args) }));
vi.mock('../utils/paths', () => ({ infraDir: '/app/cella/infra' }));
const { readDatabaseOutputs } = await import('./store-outputs');

describe('readDatabaseOutputs', () => {
  it('must not read a failed output read as a stack without a database: it would skip the roles after a completed up', () => {
    spawnSync.mockReturnValue({ status: 255, stdout: '', stderr: 'error: blob (key "...") (code=Unknown)' });
    expect(() => readDatabaseOutputs({}, 'organization/infra/production')).toThrow(/exited 255/);
    spawnSync.mockReturnValue({ status: 0, stdout: 'not json', stderr: '' });
    expect(() => readDatabaseOutputs({}, 'organization/infra/production')).toThrow(/does not parse/);
  });
});
