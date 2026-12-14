// review:unreviewed

import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearOrganizationEnv, makeFetch } from '../../tests/helpers/fake-fetch';
import { classifyPrincipal, describeKey, organizationIdOfKey, requireIamManager, resolveOperatorIdentity } from './operator-identity';
import { allPrincipalNames } from './principals';

const names = allPrincipalNames({ slug: 'cella', appSlug: 'cella' }, 'production');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('resolveOperatorIdentity', () => {
  it('must not read a privileged key from the environment: an Owner API key there is no part of the identity', () => {
    const id = resolveOperatorIdentity({
      SCW_OWNER_ACCESS_KEY: 'SCWOWNER',
      SCW_OWNER_SECRET_KEY: 'o',
      SCW_BOOTSTRAP_ACCESS_KEY: 'SCWB',
      SCW_BOOTSTRAP_SECRET_KEY: 'b',
    });
    expect(id).toEqual({ observer: undefined, ambient: undefined, warnings: [] });
  });
  it("keeps the process's SCW_* pair apart as ambient, never as the observer key", () => {
    const id = resolveOperatorIdentity({ SCW_ACCESS_KEY: 'SCWCI', SCW_SECRET_KEY: 'c' });
    expect(id.observer).toBeUndefined();
    expect(id.ambient).toEqual({ accessKey: 'SCWCI', secretKey: 'c' });
  });
  it('treats a half-set pair as absent, with a warning, instead of aborting', () => {
    const id = resolveOperatorIdentity({ SCW_OBSERVER_ACCESS_KEY: 'SCWX' });
    expect(id.observer).toBeUndefined();
    expect(id.warnings[0]).toMatch(/must be set together.*ignoring/);
  });
});

describe('describeKey / classifyPrincipal', () => {
  it('describes an application key and classifies engine applications by name', async () => {
    const { fn } = makeFetch([
      { method: 'GET', match: '/api-keys/SCWCI', body: { access_key: 'SCWCI', application_id: 'app-ci', expires_at: '2026-09-24T12:54:29Z' } },
      { method: 'GET', match: '/applications/app-ci', body: { name: 'cella-production-ci-deploy' } },
    ]);
    vi.stubGlobal('fetch', fn);
    const desc = await describeKey({ accessKey: 'SCWCI', secretKey: 's' });
    expect(desc).toMatchObject({ bearer: 'application', name: 'cella-production-ci-deploy', bearerId: 'app-ci' });
    expect(classifyPrincipal(desc, names)).toBe('ci-deploy');
  });
  it('classifies an application the engine does not name as an outside application', () => {
    const desc = { accessKey: 'k', bearer: 'application' as const, name: 'something-else', bearerId: 'id' };
    expect(classifyPrincipal(desc, names)).toBe('application');
  });
  it('describes a user key as owner or member', async () => {
    const { fn } = makeFetch([
      { method: 'GET', match: '/api-keys/SCWU', body: { access_key: 'SCWU', user_id: 'u-1' } },
      { method: 'GET', match: '/users/u-1', body: { email: 'flip@example.com', type: 'owner' } },
    ]);
    vi.stubGlobal('fetch', fn);
    const desc = await describeKey({ accessKey: 'SCWU', secretKey: 's' });
    expect(desc).toMatchObject({ bearer: 'owner', name: 'flip@example.com' });
    expect(classifyPrincipal(desc, names)).toBe('owner');
  });
});

describe('organizationIdOfKey', () => {
  const pair = { accessKey: 'SCWK', secretKey: 's' };
  clearOrganizationEnv();

  it('must not need the Account API for an application key: IAM names the organization of the key`s own bearer', async () => {
    const { fn } = makeFetch([
      { method: 'GET', match: '/api-keys/SCWK', body: { access_key: 'SCWK', application_id: 'app-1' } },
      { method: 'GET', match: '/applications/app-1', body: { name: 'cella-operator', organization_id: 'org-9' } },
      { method: 'GET', match: '/account/', body: { message: 'insufficient permissions' }, status: 403 },
    ]);
    vi.stubGlobal('fetch', fn);
    expect(await organizationIdOfKey(pair, 'proj-1')).toBe('org-9');
  });

  it("finds the organization through the key's default project before a project is known, and says what to set when it cannot", async () => {
    const { fn } = makeFetch([
      { method: 'GET', match: '/api-keys/SCWK', body: { access_key: 'SCWK', default_project_id: 'proj-default' } },
      { method: 'GET', match: '/account/v3/projects/proj-default', body: { id: 'proj-default', organization_id: 'org-1' } },
    ]);
    vi.stubGlobal('fetch', fn);
    expect(await organizationIdOfKey(pair)).toBe('org-1');
    vi.stubGlobal('fetch', makeFetch([{ method: 'GET', match: '/api-keys/SCWK', body: { access_key: 'SCWK' } }]).fn);
    await expect(organizationIdOfKey(pair)).rejects.toThrow(/SCW_DEFAULT_ORGANIZATION_ID/);
  });

  it('takes the organization from the environment first', async () => {
    vi.stubEnv('SCW_DEFAULT_ORGANIZATION_ID', 'org-env');
    vi.stubGlobal('fetch', makeFetch([]).fn);
    expect(await organizationIdOfKey(pair)).toBe('org-env');
  });
});

describe('requireIamManager', () => {
  const org = 'org-1';
  it('accepts an Owner key without consulting policies', async () => {
    const { fn } = makeFetch([
      { method: 'GET', match: '/api-keys/SCWU', body: { access_key: 'SCWU', user_id: 'u-1' } },
      { method: 'GET', match: '/users/u-1', body: { email: 'flip@example.com', type: 'owner' } },
    ]);
    vi.stubGlobal('fetch', fn);
    const { role } = await requireIamManager({ pair: { accessKey: 'SCWU', secretKey: 's' }, names, organizationId: org });
    expect(role).toBe('owner');
  });
  it('rejects an application the engine created by name with the reason', async () => {
    const { fn } = makeFetch([
      { method: 'GET', match: '/api-keys/SCWCI', body: { access_key: 'SCWCI', application_id: 'app-ci' } },
      { method: 'GET', match: '/applications/app-ci', body: { name: 'cella-production-ci-deploy' } },
    ]);
    vi.stubGlobal('fetch', fn);
    await expect(requireIamManager({ pair: { accessKey: 'SCWCI', secretKey: 's' }, names, organizationId: org })).rejects.toThrow(
      /CI deploy application.*not an Owner API key/,
    );
  });
  it('accepts an application holding IAMManager and rejects one without', async () => {
    const base = [
      { method: 'GET', match: '/api-keys/SCWA', body: { access_key: 'SCWA', application_id: 'app-x' } },
      { method: 'GET', match: '/applications/app-x', body: { name: 'ops-privileged' } },
    ];
    const { fn } = makeFetch([
      ...base,
      {
        method: 'GET',
        match: '/policies?organization_id=org-1',
        body: { policies: [{ id: 'p-1', name: 'x', application_id: 'app-x' }], total_count: 1 },
      },
      { method: 'GET', match: '/rules?policy_id=p-1', body: { rules: [{ permission_set_names: ['ProjectManager', 'IAMManager'] }] } },
    ]);
    vi.stubGlobal('fetch', fn);
    await expect(requireIamManager({ pair: { accessKey: 'SCWA', secretKey: 's' }, names, organizationId: org })).resolves.toMatchObject({
      role: 'application',
    });
    const withoutGrant = makeFetch([
      ...base,
      {
        method: 'GET',
        match: '/policies?organization_id=org-1',
        body: { policies: [{ id: 'p-1', name: 'x', application_id: 'app-x' }], total_count: 1 },
      },
      { method: 'GET', match: '/rules?policy_id=p-1', body: { rules: [{ permission_set_names: ['IAMReadOnly'] }] } },
    ]);
    vi.stubGlobal('fetch', withoutGrant.fn);
    await expect(requireIamManager({ pair: { accessKey: 'SCWA', secretKey: 's' }, names, organizationId: org })).rejects.toThrow(
      /no IAMManager grant/,
    );
  });
});
