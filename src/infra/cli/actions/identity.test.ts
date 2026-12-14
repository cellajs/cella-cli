// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { type IdentityPlan, identityPlanIsEmpty } from './identity';

const asDeclared: IdentityPlan = { missingApplications: [], policies: [], keys: [], extraPolicies: [], observer: 'none' };

describe('identity plan', () => {
  it('is empty when every application exists, every policy and the uploads key are as declared and the observer is in place', () => {
    expect(identityPlanIsEmpty({ ...asDeclared, policies: [{ policy: 'a', change: 'none' }] })).toBe(true);
    expect(identityPlanIsEmpty({ ...asDeclared, missingApplications: ['app-staging-uploads'] })).toBe(false);
    const key = { application: 'app-staging-uploads', label: 'Uploads key', secretNames: { accessKey: 'a', secretKey: 's' } };
    expect(identityPlanIsEmpty({ ...asDeclared, keys: [{ key, change: 'make', extra: [] }] })).toBe(false);
    expect(identityPlanIsEmpty({ ...asDeclared, observer: 'key' })).toBe(false);
  });
});
