// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { identityChangeLines } from '../../tasks/identity-plan';
import { type IdentityPlan, identityPlanIsEmpty } from './identity';

const asDeclared: IdentityPlan = {
  missingApplications: [],
  deployApplication: 'app-staging-ci-deploy',
  policies: [],
  keys: [],
  extraPolicies: [],
  observer: 'none',
};

describe('identity plan', () => {
  it('is empty when every application exists, every policy and the uploads key are as declared and the observer is in place', () => {
    expect(identityPlanIsEmpty({ ...asDeclared, policies: [{ policy: 'a', change: 'none' }] })).toBe(true);
    expect(identityPlanIsEmpty({ ...asDeclared, missingApplications: ['app-staging-uploads'] })).toBe(false);
    const key = { application: 'app-staging-uploads', label: 'Uploads key', secretNames: { accessKey: 'a', secretKey: 's' } };
    expect(identityPlanIsEmpty({ ...asDeclared, keys: [{ key, change: 'make', extra: [] }] })).toBe(false);
    expect(identityPlanIsEmpty({ ...asDeclared, observer: 'key' })).toBe(false);
  });

  it('sends a missing deploy application to rotate-keys, as identities makes only the keyed ones', () => {
    const lines = identityChangeLines({ ...asDeclared, missingApplications: ['app-staging-ci-deploy', 'app-staging-uploads'] });
    expect(lines[0]).toMatch(/^application app-staging-ci-deploy: to create with ".*rotate-keys"$/);
    expect(lines[1]).toBe('application app-staging-uploads: to create');
  });
});
