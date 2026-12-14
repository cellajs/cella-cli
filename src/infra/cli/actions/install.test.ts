// review status:unreviewed

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InfraContext } from '../shared';

const runOwnerMoment = vi.fn();
const acquireOperatorKey = vi.fn();
const runOperatorPart = vi.fn();

vi.mock('./install-owner-moment', () => ({ runOwnerMoment: (...args: unknown[]) => runOwnerMoment(...args) }));
vi.mock('./operator-key', () => ({ acquireOperatorKey: (...args: unknown[]) => acquireOperatorKey(...args) }));
vi.mock('./install-checklist', () => ({ printLaunchChecklist: async () => {} }));
vi.mock('./install-operator-part', () => ({ runOperatorPart: (...args: unknown[]) => runOperatorPart(...args) }));

const { runInstall } = await import('./install');

const context = { environment: 'staging', projectId: 'project-staging', state: 'bootstrapped', appConfig: { slug: 'demo' } } as InfraContext;
const operator = { accessKey: 'SCWOPERATOR', secretKey: 'operator-secret', organizationId: 'org-1' };
const ciKey = { accessKey: 'SCWNEWDEPLOY', secretKey: 'new-deploy-secret', projectId: 'project-staging', organizationId: 'org-1' };

beforeEach(() => {
  vi.clearAllMocks();
  acquireOperatorKey.mockResolvedValue(operator);
  runOwnerMoment.mockResolvedValue({ projectId: 'project-staging', ciKey });
});

describe('runInstall', () => {
  it('leaves the copy to the operator part on an install, which writes it with the rest of the engine folder', async () => {
    await runInstall({ ...context, state: 'fresh' });
    expect(runOperatorPart).toHaveBeenCalledWith({ ...context, state: 'fresh' }, operator, { projectId: 'project-staging', ciKey });
  });
});
