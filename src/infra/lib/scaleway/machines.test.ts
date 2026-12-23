// review:unreviewed

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMachine } from './machines';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('createMachine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // A deploy of 2026-12-14 lost a role to one such 500: its new machine was deleted while the other roles switched.
  it('sends the group of the private NIC again after a 500, and powers the machine on', async () => {
    const groupStatuses = [500, 200];
    const sent: string[] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const call = `${init.method} ${url.replace('https://api.scaleway.com/instance/', '')}`;
      sent.push(call);
      if (call === 'POST v1/zones/nl-ams-1/servers') return json({ server: { id: 'srv', name: 'app-ingest-a', state: 'stopped' } });
      if (call === 'POST v1/zones/nl-ams-1/servers/srv/private_nics') return json({ private_nic: { id: 'nic' } });
      if (call === 'GET v1/zones/nl-ams-1/servers/srv/private_nics/nic') return json({ private_nic: { state: 'available' } });
      if (call === 'PATCH v2alpha1/zones/nl-ams-1/private-network-interfaces/nic') return json({ message: 'Internal error' }, groupStatuses.shift());
      if (call === 'POST v1/zones/nl-ams-1/servers/srv/action') return json({});
      throw new Error(`a call the test does not expect: ${call}`);
    });
    vi.stubGlobal('fetch', fetch);

    const made = createMachine({ secretKey: 'k' }, 'nl-ams-1', {
      name: 'app-ingest-a',
      type: 'DEV1-S',
      image: 'docker',
      projectId: 'project',
      securityGroupId: 'group',
      tags: [],
      userData: {},
      privateNic: { privateNetworkId: 'network' },
    }).catch((error: unknown) => error);
    await vi.runAllTimersAsync();

    expect(await made).toMatchObject({ id: 'srv' });
    expect(sent.filter((call) => call.startsWith('PATCH v2alpha1'))).toHaveLength(2);
    expect(sent.at(-1)).toBe('POST v1/zones/nl-ams-1/servers/srv/action');
  });
});
