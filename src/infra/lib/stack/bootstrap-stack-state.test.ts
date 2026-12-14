// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { detectDbPublicEndpoint, inFirstProvisioning } from './bootstrap-stack-state';

describe('detectDbPublicEndpoint', () => {
  it('true when the config opts in (quoted or bare)', () => {
    expect(detectDbPublicEndpoint('config:\n  infra:dbPublicEndpoint: "true"\n')).toBe(true);
    expect(detectDbPublicEndpoint('config:\n  infra:dbPublicEndpoint: true\n')).toBe(true);
  });

  it('false when off, absent, or no yaml', () => {
    expect(detectDbPublicEndpoint('config:\n  infra:dbPublicEndpoint: "false"\n')).toBe(false);
    expect(detectDbPublicEndpoint('config:\n  scaleway:projectId: abc\n')).toBe(false);
    expect(detectDbPublicEndpoint()).toBe(false);
  });
});

describe('inFirstProvisioning', () => {
  it('holds for a fresh stack and for the resume of a first provisioning, and no longer once the marker is gone', () => {
    expect(inFirstProvisioning({ state: 'fresh' })).toBe(true);
    expect(inFirstProvisioning({ state: 'bootstrapped', stackYaml: 'config:\n  bootstrap:computeDeferred: 2026-10-14T00:00:00Z\n' })).toBe(true);
    expect(inFirstProvisioning({ state: 'bootstrapped', stackYaml: 'config:\n  infra:bootstrapComplete: x\n' })).toBe(false);
  });
});
