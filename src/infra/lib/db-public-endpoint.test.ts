// review status:unreviewed

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closePublicEndpoints, endpointAddress, openPublicEndpoint, parseAclInput, publicEndpoints } from './db-public-endpoint';
import type { RdbEndpoint, RdbInstance } from './scaleway/scaleway-rdb';

// Endpoint shapes as the RDB API returns them: one detail object set, the other two null.
const privateEndpoint: RdbEndpoint = {
  id: 'ep-private',
  ip: '10.0.0.5',
  port: 5432,
  hostname: 'abc.rdb.fr-par.privatedns',
  private_network: { private_network_id: 'pn-1', provisioning_mode: 'ipam' },
  load_balancer: null,
  direct_access: null,
};
const lbEndpoint: RdbEndpoint = { id: 'ep-lb', ip: '51.158.210.62', port: 6317, hostname: null, private_network: null, load_balancer: {} };

const instance = (status: string, endpoints: RdbEndpoint[]): RdbInstance => ({ id: 'i-1', name: 'cella-postgres', status, endpoints });

describe('publicEndpoints', () => {
  it('selects the load-balancer endpoint and never the private-network one the services use', () => {
    expect(publicEndpoints(instance('ready', [privateEndpoint, lbEndpoint]))).toEqual([lbEndpoint]);
  });

  it('ignores a direct-access endpoint and an instance without endpoints', () => {
    expect(publicEndpoints(instance('ready', [{ id: 'ep-direct', port: 5432, direct_access: {} }]))).toEqual([]);
    expect(publicEndpoints({})).toEqual([]);
  });

  it('names an endpoint by hostname, else by IP', () => {
    expect(endpointAddress(lbEndpoint)).toBe('51.158.210.62:6317');
    expect(endpointAddress({ ...lbEndpoint, hostname: 'db.example.com' })).toBe('db.example.com:6317');
  });
});

/**
 * A fake RDB client whose `getInstance` answers the next read, the last one repeating, and that records each call. The helpers sleep between
 * reads on fake timers, which `settle` runs to the end.
 */
function fakeClient(reads: RdbInstance[], aclRules: string[] = []) {
  const steps: string[] = [];
  const client = {
    getInstance: async (id: string) => {
      steps.push(`read:${id}`);
      return reads.length > 1 ? (reads.shift() as RdbInstance) : (reads[0] as RdbInstance);
    },
    listAclRules: async () => {
      steps.push('acl');
      return aclRules.map((ip) => ({ ip }));
    },
    createLoadBalancerEndpoint: async () => {
      steps.push('create');
    },
    deleteEndpoint: async (id: string) => {
      steps.push(`delete:${id}`);
    },
  };
  return { client, steps };
}

/** Run the helper's polling on fake timers to its end; the outcome is asserted on `pending`, held before the timers run. */
async function settle<T>(pending: Promise<T>): Promise<void> {
  await vi.runAllTimersAsync();
  await pending;
}

const log = () => {};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('closePublicEndpoints', () => {
  it('deletes the public endpoint once the instance is ready, then re-reads until it shows none', async () => {
    const { client, steps } = fakeClient([
      instance('configuring', [privateEndpoint, lbEndpoint]),
      instance('ready', [privateEndpoint, lbEndpoint]),
      instance('configuring', [privateEndpoint, lbEndpoint]),
      instance('ready', [privateEndpoint]),
    ]);
    await settle(expect(closePublicEndpoints(client, 'i-1', log)).resolves.toEqual({ deleted: ['51.158.210.62:6317'] }));
    expect(steps).toEqual(['read:i-1', 'read:i-1', 'delete:ep-lb', 'read:i-1', 'read:i-1']);
  });

  it('fails when the endpoint is still listed after the polling budget', async () => {
    const { client } = fakeClient([instance('ready', [privateEndpoint, lbEndpoint])]);
    await settle(expect(closePublicEndpoints(client, 'i-1', log)).rejects.toThrow(/'ready' with public endpoint\(s\) 51\.158\.210\.62:6317 left/));
  });

  it('deletes nothing while the instance never becomes ready', async () => {
    const { client, steps } = fakeClient([instance('backuping', [privateEndpoint, lbEndpoint])]);
    await settle(expect(closePublicEndpoints(client, 'i-1', log)).rejects.toThrow(/stays 'backuping', so no endpoint was deleted/));
    expect(steps.some((step) => step.startsWith('delete'))).toBe(false);
  });
});

describe('openPublicEndpoint', () => {
  // db-open after a db-close: the instance has no endpoint, whatever the stack state still records.
  it('makes the endpoint on an instance without one and answers it once it is dialable', async () => {
    const { client, steps } = fakeClient(
      [
        instance('ready', [privateEndpoint]),
        instance('configuring', [privateEndpoint, { ...lbEndpoint, ip: null, port: undefined }]),
        instance('ready', [privateEndpoint, lbEndpoint]),
      ],
      ['178.226.241.107/32'],
    );
    await settle(expect(openPublicEndpoint(client, 'i-1', log)).resolves.toEqual({ endpoint: lbEndpoint, created: true }));
    expect(steps).toEqual(['read:i-1', 'acl', 'create', 'read:i-1', 'read:i-1']);
  });

  it('makes no endpoint on an instance without an ACL rule, which Scaleway would open to every address', async () => {
    const { client, steps } = fakeClient([instance('ready', [privateEndpoint])], []);
    await settle(expect(openPublicEndpoint(client, 'i-1', log)).rejects.toThrow(/no ACL rule, so no endpoint was made/));
    expect(steps).not.toContain('create');
  });
});

describe('parseAclInput: one entry', () => {
  it('adds /32 to a bare address', () => {
    expect(parseAclInput('203.0.113.7')).toEqual({ ok: true, cidrs: ['203.0.113.7/32'] });
    expect(parseAclInput('255.255.255.255')).toEqual({ ok: true, cidrs: ['255.255.255.255/32'] });
  });

  it('keeps a valid explicit prefix', () => {
    expect(parseAclInput(' 198.51.100.0/24 ')).toEqual({ ok: true, cidrs: ['198.51.100.0/24'] });
  });

  it('refuses all-internet ranges', () => {
    expect(parseAclInput('0.0.0.0/0').ok).toBe(false);
    expect(parseAclInput('203.0.113.7/0').ok).toBe(false);
    expect(parseAclInput('0.0.0.0/32').ok).toBe(false);
  });

  it('rejects malformed input', () => {
    for (const entry of ['203.0.113.7/33', '203.0.113.7/24/8', '', 'not-an-ip', 'not-an-ip/24', '256.0.0.1', '203.0.113', '203.0.113.01']) {
      expect(parseAclInput(entry).ok, entry).toBe(false);
    }
  });

  it('refuses IPv6 entries, naming the reason: the Scaleway database ACL takes IPv4 only', () => {
    for (const entry of ['2001:db8::1', '2001:db8:1234::/48', '2001:db8::/32', '::/0', 'fe80::1%eth0', '2001:db8::/129']) {
      expect(parseAclInput(entry), entry).toMatchObject({ ok: false, reason: expect.stringContaining('IPv4 only') });
    }
  });

  it('must not open the database to a range wider than /24', () => {
    expect(parseAclInput('198.51.0.0/16')).toMatchObject({ ok: false, reason: expect.stringContaining('/24') });
    expect(parseAclInput('198.51.100.0/23').ok).toBe(false);
  });

  it('must not open the database to the whole internet', () => {
    for (const entry of ['0.0.0.0/0', '::/0', '::', '2001:db8::1/0', '0.0.0.0/8']) {
      expect(parseAclInput(entry).ok, entry).toBe(false);
    }
  });

  it('must not open the database to all of IPv4 via an IPv4-mapped IPv6 range', () => {
    // The provider hands a mapped range to Scaleway as the IPv4 range it names, so it carries the IPv4 rules.
    for (const entry of ['::ffff:0.0.0.0/96', '::ffff:0:0/96', '::fffe:0:0/95', '::ffff:0.0.0.0/97']) {
      expect(parseAclInput(entry).ok, entry).toBe(false);
    }
    // A mapped /112 is an IPv4 /16: wider than /24.
    expect(parseAclInput('::ffff:198.51.0.0/112')).toMatchObject({ ok: false, reason: expect.stringContaining('/24') });
    // Positive control: a narrow mapped range becomes the IPv4 range it names.
    expect(parseAclInput('::ffff:198.51.100.7')).toEqual({ ok: true, cidrs: ['198.51.100.7/32'] });
    expect(parseAclInput('::ffff:198.51.100.0/120')).toEqual({ ok: true, cidrs: ['198.51.100.0/24'] });
  });

  it('must not open the whole internet via the host bits of a wide range', () => {
    // 0.0.0.1/1 is 0.0.0.0/1: an entry is judged by the network it names.
    expect(parseAclInput('0.0.0.1/1').ok).toBe(false);
    expect(parseAclInput('198.51.100.7/24')).toEqual({ ok: true, cidrs: ['198.51.100.0/24'] });
  });
});

describe('parseAclInput: the list', () => {
  it('parses and de-duplicates a comma-separated list', () => {
    expect(parseAclInput('203.0.113.7, 198.51.100.0/24, 203.0.113.7/32')).toEqual({ ok: true, cidrs: ['203.0.113.7/32', '198.51.100.0/24'] });
  });

  it('fails on the first invalid entry', () => {
    const result = parseAclInput('203.0.113.7, 0.0.0.0/0');
    expect(result.ok).toBe(false);
  });

  it('fails when empty', () => {
    expect(parseAclInput('   ').ok).toBe(false);
  });

  it('must not open the whole internet via entries that together cover it', () => {
    // Two halves of IPv4 (the network of 0.0.0.1/1 is 0.0.0.0/1).
    expect(parseAclInput('0.0.0.1/1, 128.0.0.0/1').ok).toBe(false);
  });
});
