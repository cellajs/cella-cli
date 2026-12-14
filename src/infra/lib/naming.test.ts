// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { fakeConfig } from '../tests/helpers/fake-config';
import { deriveInfra, frontendApexIssue } from './naming';

describe('deriveInfra', () => {
  it('derives stable naming for the canonical production config', () => {
    const d = deriveInfra(fakeConfig());
    expect(d.naming.prefix).toBe('cella');
    expect(d.naming.frontendBucket).toBe('cella-frontend');
    expect(d.naming.publicBucket).toBe('cella-public');
    expect(d.naming.privateBucket).toBe('cella-private');
    expect(d.naming.pulumiStateBucket).toBe('cella-pulumi-state');
    expect(d.naming.bootDiagBucket).toBe('cella-boot-diag');
    expect(d.naming.resource('lb')).toBe('cella-lb');
  });

  it('dbName replaces hyphens with underscores (PostgreSQL identifier constraint)', () => {
    expect(deriveInfra(fakeConfig()).naming.dbName).toBe('cella');
    expect(deriveInfra(fakeConfig({ slug: 'cella-staging' })).naming.dbName).toBe('cella_staging');
  });

  it('tagsAsMap carries the same tags as real key→value pairs', () => {
    const d = deriveInfra(fakeConfig({ slug: 'cella', mode: 'staging' }));
    expect(d.tagsAsMap).toEqual({ env: 'staging', app: 'cella', 'managed-by': 'pulumi' });
    // Guard against the historic `split(':')` bug: no key may embed `=`,
    // and no value may be undefined.
    for (const [key, value] of Object.entries(d.tagsAsMap)) {
      expect(key).not.toContain('=');
      expect(value).toBeTypeOf('string');
    }
  });
});

describe('frontendApexIssue', () => {
  const apexServices = {
    frontend: { enabled: true, publicUrl: 'https://cellajs.com' },
    backend: { enabled: true, publicUrl: 'https://api.cellajs.com' },
    cdc: { enabled: true },
    yjs: { enabled: false, publicUrl: 'https://yjs.cellajs.com' },
    mcp: { enabled: false, publicUrl: 'https://mcp.cellajs.com' },
  };

  it('deriveInfra rejects an apex-hosted frontend with an actionable error', () => {
    expect(() => deriveInfra(fakeConfig({ services: apexServices }))).toThrow(/zone apex/);
    expect(() => deriveInfra(fakeConfig({ services: apexServices }))).toThrow(/www\.cellajs\.com/);
  });

  it('is silent for a subdomain frontend (the canonical config)', () => {
    expect(frontendApexIssue(fakeConfig())).toBeUndefined();
  });

  it('is silent without a real domain (dev/test) and for a disabled frontend', () => {
    expect(frontendApexIssue(fakeConfig({ domain: 'localhost', services: apexServices }))).toBeUndefined();
    expect(
      frontendApexIssue(fakeConfig({ services: { ...apexServices, frontend: { enabled: false, publicUrl: 'https://cellajs.com' } } })),
    ).toBeUndefined();
  });
});
