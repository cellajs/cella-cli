// review:unreviewed

import { describe, expect, it } from 'vitest';
import { type BootDiagnosticsReader, releaseDiagnostics } from './boot-diagnostics';

const diagnostics = (release: string, rc = 0) => `service=backend\nrelease=${release}\nboot_rc=${rc}\n\nboot log`;

function reader(objects: Record<string, string>): BootDiagnosticsReader {
  return { list: async () => Object.keys(objects), read: async (key) => objects[key] ?? '' };
}

describe('a release’s boot diagnostics', () => {
  it('must not take an older release’s boot diagnostics for the deploying one: a machine that never reported has none', async () => {
    const objects = {
      'backend-20261024T100000Z-boot.log': diagnostics('a'.repeat(40)),
      'cdc-20261025T090000Z-boot.log': diagnostics('b'.repeat(40), 1),
    };
    const [backend, cdc] = await releaseDiagnostics(reader(objects), ['backend', 'cdc'], 'bbbbbbb');
    expect(backend).toEqual({ service: 'backend', newestOther: { key: 'backend-20261024T100000Z-boot.log', release: 'a'.repeat(40) } });
    expect(cdc?.diagnostics).toMatchObject({ key: 'cdc-20261025T090000Z-boot.log', failed: true });
  });
});
