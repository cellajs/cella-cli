// review:unreviewed

import { describe, expect, it } from 'vitest';
import { applicationChangeLines } from '../../tasks/application-plan';
import { type ApplicationPlan, applicationPlanIsEmpty } from './applications';

const asDeclared: ApplicationPlan = {
  missingApplications: [],
  deployApplication: 'app-staging-ci-deploy',
  policies: [],
  keys: [],
  extraPolicies: [],
  observer: 'none',
};

describe('application plan', () => {
  it('is empty when every application exists, every policy and the uploads key are as declared and the observer is in place', () => {
    expect(applicationPlanIsEmpty({ ...asDeclared, policies: [{ policy: 'a', change: 'none' }] })).toBe(true);
    expect(applicationPlanIsEmpty({ ...asDeclared, missingApplications: ['app-staging-uploads'] })).toBe(false);
    const key = { application: 'app-staging-uploads', label: 'Uploads key', secretNames: { accessKey: 'a', secretKey: 's' } };
    expect(applicationPlanIsEmpty({ ...asDeclared, keys: [{ key, change: 'make', extra: [] }] })).toBe(false);
    expect(applicationPlanIsEmpty({ ...asDeclared, observer: 'key' })).toBe(false);
  });

  it('sends a missing deploy application to rotate-keys, as the IAM update makes only the keyed ones', () => {
    const lines = applicationChangeLines({ ...asDeclared, missingApplications: ['app-staging-ci-deploy', 'app-staging-uploads'] });
    expect(lines[0]).toMatch(/^application app-staging-ci-deploy: to create with ".*rotate-keys"$/);
    expect(lines[1]).toBe('application app-staging-uploads: to create');
  });
});
