// review status:unreviewed

import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { type GeoipManifest, type GeoipRefreshPlan, sequenceGeoipRefresh, verifyMmdbArchive } from './geoip-refresh';

const now = new Date('2026-09-23T10:00:00Z');
/** The smallest payload the verifier accepts: anything ending in the MMDB metadata marker. */
const mmdb = gzipSync(Buffer.concat([Buffer.from('tree-and-data'), Buffer.from('\xab\xcd\xefMaxMind.com', 'latin1')]));

const manifest: GeoipManifest = { month: '2026-08', publishedAt: '2026-08-02T06:00:00Z', months: { country: '2026-08', asn: '2026-08' } };

/** A plan whose effects all succeed for the target month. */
function makePlan(overrides: Partial<GeoipRefreshPlan> = {}) {
  const plan: GeoipRefreshPlan = {
    bucket: 'cella-public',
    prefix: 'geoip',
    month: '2026-09',
    kinds: ['country', 'asn'],
    fetchDatabase: vi.fn(async () => ({ status: 200, body: new Uint8Array(mmdb) })),
    readManifest: vi.fn(async () => ({ manifest: manifest })),
    putObject: vi.fn(async () => {}),
    now: () => now,
    log: () => {},
    ...overrides,
  };
  return { plan };
}

describe('sequenceGeoipRefresh', () => {
  it('is a no-op when the manifest already carries the target month', async () => {
    const { plan } = makePlan({ readManifest: async () => ({ manifest: { ...manifest, month: '2026-09' } }) });
    const result = await sequenceGeoipRefresh(plan);

    expect(result).toMatchObject({ published: false, skipped: 'up-to-date' });
    expect(plan.fetchDatabase).not.toHaveBeenCalled();
    expect(plan.putObject).not.toHaveBeenCalled();
  });

  it('skips a manifest younger than maxAgeDays, the deploy pipeline gate', async () => {
    const { plan } = makePlan({ maxAgeDays: 35, readManifest: async () => ({ manifest: { ...manifest, publishedAt: '2026-09-01T00:00:00Z' } }) });
    const result = await sequenceGeoipRefresh(plan);

    expect(result).toMatchObject({ published: false, skipped: 'fresh' });
    expect(plan.fetchDatabase).not.toHaveBeenCalled();
  });

  it('publishes past the age gate once the manifest is old enough', async () => {
    const { plan } = makePlan({ maxAgeDays: 35 });
    expect((await sequenceGeoipRefresh(plan)).published).toBe(true);
  });

  it('publishes over a manifest dated in the future, which no age gate would ever let expire', async () => {
    const future = { ...manifest, month: '2099-12', publishedAt: '2099-12-01T00:00:00Z' };
    const { plan } = makePlan({ maxAgeDays: 35, readManifest: async () => ({ manifest: future }) });
    expect((await sequenceGeoipRefresh(plan)).published).toBe(true);
  });

  it('falls back to the previous month when DB-IP has not published the target yet', async () => {
    const { plan } = makePlan({
      fetchDatabase: vi.fn(async (url: string) =>
        url.includes('2026-09') ? { status: 404, body: null } : { status: 200, body: new Uint8Array(mmdb) },
      ),
    });
    const result = await sequenceGeoipRefresh(plan);

    expect(result.published).toBe(true);
    expect(result.manifest.month).toBe('2026-08');
    expect(result.manifest.months.asn).toBe('2026-08');
    expect(plan.fetchDatabase).toHaveBeenCalledTimes(4);
  });

  it('uploads nothing when a download fails or an archive does not verify', async () => {
    const failing = makePlan({ fetchDatabase: async () => ({ status: 500, body: null }) });
    await expect(sequenceGeoipRefresh(failing.plan)).rejects.toThrow(/HTTP 500/);
    expect(failing.plan.putObject).not.toHaveBeenCalled();

    const html = makePlan({
      fetchDatabase: async (url) => ({
        status: 200,
        body: url.includes('asn') ? new Uint8Array(gzipSync('<html>rate limited</html>')) : new Uint8Array(mmdb),
      }),
    });
    await expect(sequenceGeoipRefresh(html.plan)).rejects.toThrow(/asn archive .* rejected: no MMDB metadata/);
    expect(html.plan.putObject).not.toHaveBeenCalled();
  });
});

describe('verifyMmdbArchive', () => {
  it('accepts a gzipped MMDB and refuses plain bytes', () => {
    expect(verifyMmdbArchive(new Uint8Array(mmdb))).toMatchObject({ ok: true });
    expect(verifyMmdbArchive(new Uint8Array([1, 2, 3]))).toMatchObject({ ok: false, reason: expect.stringMatching(/gzip/) });
  });
});
