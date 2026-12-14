// review status:unreviewed

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { autoAcceptDefaults, stackNameFor } from './shared';

const savedArgv = process.argv;

beforeEach(() => {
  process.argv = ['node', 'infra-cli.ts'];
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  process.argv = savedArgv;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('autoAcceptDefaults', () => {
  it('must not let the environment answer for the operator: INFRA_NON_INTERACTIVE no longer exists', () => {
    vi.stubEnv('INFRA_NON_INTERACTIVE', '1');
    expect(autoAcceptDefaults()).toBe(false);
  });
});

describe('stackNameFor', () => {
  it('derives the DIY-backend stack name from the mode', () => {
    expect(stackNameFor({ environment: 'production' })).toBe('organization/infra/production');
  });
});
