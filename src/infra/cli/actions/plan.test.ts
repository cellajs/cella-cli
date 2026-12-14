// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { pulumiUpArgs } from '../../lib/stack/pulumi-up';
import { planArgs } from './plan';

describe('planArgs', () => {
  it('must not show a plan the up does not carry out: both refresh, or the up would skip the drift the operator confirmed', () => {
    expect(planArgs('s')).toContain('--refresh');
    expect(pulumiUpArgs('s', { skipPreview: true, refresh: true })).toContain('--refresh');
  });
});
