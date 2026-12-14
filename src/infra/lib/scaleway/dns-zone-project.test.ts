// review:unreviewed

import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveDnsProjectIds, resolveDnsZoneProjectId } from './dns-zone-project';

/** Stubs the global fetch with a DNS API that lists `zones`, and returns the stub. */
function zonesFetch(zones: Array<{ domain: string; subdomain: string; project_id: string }>) {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ dns_zones: zones })));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const auth = { secretKey: 'sk' };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('resolveDnsZoneProjectId', () => {
  it('matches the exact zone', async () => {
    zonesFetch([{ domain: 'cella.dev', subdomain: '', project_id: 'proj-apex' }]);
    await expect(resolveDnsZoneProjectId(auth, 'cella.dev')).resolves.toBe('proj-apex');
  });

  it('matches the parent zone serving a subdomain (staging on the production apex)', async () => {
    zonesFetch([{ domain: 'cella.dev', subdomain: '', project_id: 'proj-apex' }]);
    await expect(resolveDnsZoneProjectId(auth, 'staging.cella.dev')).resolves.toBe('proj-apex');
  });

  it('prefers the most specific zone over the apex', async () => {
    zonesFetch([
      { domain: 'cella.dev', subdomain: '', project_id: 'proj-apex' },
      { domain: 'cella.dev', subdomain: 'staging', project_id: 'proj-staging' },
    ]);
    await expect(resolveDnsZoneProjectId(auth, 'staging.cella.dev')).resolves.toBe('proj-staging');
  });

  it('does not suffix-match unrelated domains', async () => {
    zonesFetch([{ domain: 'lla.dev', subdomain: '', project_id: 'proj-other' }]);
    await expect(resolveDnsZoneProjectId(auth, 'cella.dev')).resolves.toBeUndefined();
  });

  it('returns undefined for an empty dnsZone without calling the API', async () => {
    const fetch = zonesFetch([]);
    await expect(resolveDnsZoneProjectId(auth, '')).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('resolveDnsProjectIds', () => {
  it('returns app project + zone project when they differ', async () => {
    zonesFetch([{ domain: 'cella.dev', subdomain: '', project_id: 'proj-apex' }]);
    await expect(resolveDnsProjectIds(auth, 'staging.cella.dev', 'proj-app')).resolves.toEqual(['proj-app', 'proj-apex']);
  });

  it('deduplicates when the zone lives in the app project', async () => {
    zonesFetch([{ domain: 'cella.dev', subdomain: '', project_id: 'proj-app' }]);
    await expect(resolveDnsProjectIds(auth, 'cella.dev', 'proj-app')).resolves.toEqual(['proj-app']);
  });

  it('falls back to the app project when the zone lookup fails', async () => {
    vi.stubGlobal('fetch', async () => new Response('{"message":"forbidden"}', { status: 403 }));
    await expect(resolveDnsProjectIds(auth, 'cella.dev', 'proj-app')).resolves.toEqual(['proj-app']);
  });
});
