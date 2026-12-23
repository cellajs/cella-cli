// review:unreviewed

import { describe, expect, it } from 'vitest';
import { appStorageNeeds, enabledServices, placeServices, type ServiceDefinition, services } from './services';

const allOff = { yjs: { enabled: false }, mcp: { enabled: false }, oauth: { enabled: false } };

describe('enabledServices', () => {
  it('leaves out a service whose entry says enabled false and keeps every other', () => {
    const enabled = enabledServices({ yjs: { enabled: false }, mcp: { enabled: true } }).map((s) => s.slug);
    expect(enabled).toEqual(services.map((s) => s.slug).filter((slug) => slug !== 'yjs'));
  });
});

describe('placeServices (placement is independent of enablement)', () => {
  it('singleVM keeps the host, folds co-hosted workers, collocates placement-host containers', () => {
    const placed = placeServices(services, true);
    expect(placed.vm.map((s) => s.slug)).toEqual(['backend']);
    expect(placed.coHosted.map((s) => s.slug)).toEqual(['cdc', 'yjs', 'mcp', 'oauth', 'jobs']);
    expect(placed.collocated.map((s) => s.slug)).toEqual(['frontend']);
  });

  it('applies the same placement to a narrower list (the enabled set)', () => {
    const placed = placeServices(enabledServices(allOff), true);
    expect(placed.vm.map((s) => s.slug)).toEqual(['backend']);
    expect(placed.coHosted.map((s) => s.slug)).toEqual(['cdc', 'jobs']);
    expect(placed.collocated.map((s) => s.slug)).toEqual(['frontend']);
  });

  it("singleVM gives a service with placement 'vm' a machine of its own", () => {
    const placed = placeServices(
      services.map((s) => (s.slug === 'jobs' ? { ...s, placement: 'vm' } : s)),
      true,
    );
    expect(placed.vm.map((s) => s.slug)).toEqual(['backend', 'jobs']);
    expect(placed.coHosted.map((s) => s.slug)).toEqual(['cdc', 'yjs', 'mcp', 'oauth']);
  });

  it('singleVM rejects a list without a host', () => {
    const withoutHost = services.filter((s) => !s.primaryRollout);
    expect(() => placeServices(withoutHost, true)).toThrow('singleVM needs an enabled service with primaryRollout');
  });
});

describe('appStorageNeeds (optional app storage)', () => {
  const svc = (partial: { slug: string; lbRoute?: string; s3Access?: boolean }) => partial as unknown as ServiceDefinition;

  it("cella's registry needs everything: SPA bucket, upload buckets, browser origin", () => {
    const needs = appStorageNeeds(services);
    expect(needs).toEqual({ spaBucket: true, uploadBuckets: true, browserOriginSlug: 'frontend' });
  });

  it('a frontend-less API+worker registry needs no app buckets at all', () => {
    const needs = appStorageNeeds([svc({ slug: 'api', lbRoute: 'path' }), svc({ slug: 'worker' })]);
    expect(needs).toEqual({ spaBucket: false, uploadBuckets: false, browserOriginSlug: undefined });
  });

  it('an s3Access service without a browser app gets upload buckets but no CORS origin', () => {
    const needs = appStorageNeeds([svc({ slug: 'api', lbRoute: 'path', s3Access: true })]);
    expect(needs).toEqual({ spaBucket: false, uploadBuckets: true, browserOriginSlug: undefined });
  });
});
