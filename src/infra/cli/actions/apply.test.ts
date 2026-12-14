// review status:unreviewed

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InfraContext } from '../shared';

const acquireOperatorKey = vi.fn();
const reviewPlan = vi.fn();
const askToApply = vi.fn();
const runOperatorApply = vi.fn();
const openDbEndpoints = vi.fn();
const prepareClose = vi.fn();
const removeExposureOverlay = vi.fn();
const confirm = vi.fn();
const publishEngine = vi.fn();
const discardEngine = vi.fn();
const startBlockedTarget = vi.fn();

vi.mock('./start-deploy', () => ({ startBlockedTarget: (...args: unknown[]) => startBlockedTarget(...args) }));
vi.mock('../shared', () => ({
  endAction: (code: number) => {
    throw Object.assign(new Error('ended'), { name: 'ActionEnded', exitCode: code });
  },
  pointTo: (id: string) => id,
  stackNameFor: () => 'cella/production',
}));
vi.mock('./plan', () => ({ reviewPlan: (...args: unknown[]) => reviewPlan(...args), askToApply: (...args: unknown[]) => askToApply(...args) }));
vi.mock('./operator-apply', () => ({
  acquireAdmittedOperatorKey: (...args: unknown[]) => acquireOperatorKey(...args),
  runOperatorApply: (...args: unknown[]) => runOperatorApply(...args),
}));
vi.mock('./db-exposure', () => ({
  openDbEndpoints: (...args: unknown[]) => openDbEndpoints(...args),
  prepareClose: (...args: unknown[]) => prepareClose(...args),
  removeExposureOverlay: (...args: unknown[]) => removeExposureOverlay(...args),
}));
vi.mock('../prompts/back', () => ({ confirm: (...args: unknown[]) => confirm(...args) }));
vi.mock('./drop-passphrase', () => ({ dropKeptPassphrase: async () => {} }));
vi.mock('./owner-key', () => ({ printRevokeReminder: () => {} }));
vi.mock('./identity', () => ({ endOnIdentityChanges: async () => {} }));
vi.mock('./releases', () => ({ checkWaitingRelease: async () => {} }));
vi.mock('../../tasks/publish-engine', () => ({
  publishEngine: (...args: unknown[]) => publishEngine(...args),
  discardEngine: (...args: unknown[]) => discardEngine(...args),
}));

const { runApply } = await import('./apply');

const context = { environment: 'production' } as InfraContext;
const operator = { accessKey: 'SCWOPERATOR', secretKey: 'operator-secret', organizationId: 'org-1' };
const reviewed = { checkpoint: '"aaa"' };
const engine = { image: `rg.nl-ams.scw.cloud/app/infra-engine@sha256:${'1'.repeat(64)}`, imageDigest: `sha256:${'1'.repeat(64)}` };

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  acquireOperatorKey.mockResolvedValue(operator);
  openDbEndpoints.mockResolvedValue([]);
  reviewPlan.mockResolvedValue(reviewed);
  runOperatorApply.mockResolvedValue({ completed: true, verified: true });
  publishEngine.mockResolvedValue(engine);
  startBlockedTarget.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('runApply', () => {
  it('must not plan or apply while the operator keeps a public database endpoint open: the up would delete its ACL', async () => {
    openDbEndpoints.mockResolvedValue(['db.example:6317']);
    confirm.mockResolvedValue(false);

    await runApply(context);

    expect(reviewPlan).not.toHaveBeenCalled();
    expect(runOperatorApply).not.toHaveBeenCalled();
  });

  it('closes an open database endpoint in its own run, before the up that deletes the ACL', async () => {
    const close = async () => undefined;
    openDbEndpoints.mockResolvedValue(['db.example:6317']);
    confirm.mockResolvedValue(true);
    prepareClose.mockReturnValue(close);
    askToApply.mockResolvedValue(true);

    await runApply(context);

    expect(runOperatorApply).toHaveBeenCalledWith(context, expect.objectContaining({ operation: 'apply', prepare: close }));
    expect(removeExposureOverlay).toHaveBeenCalledWith('production');
  });

  it('must not apply a plan the operator declined', async () => {
    askToApply.mockResolvedValue(false);

    await runApply(context);

    expect(reviewPlan).toHaveBeenCalledWith(context, operator, { engineImage: engine.image });
    expect(runOperatorApply).not.toHaveBeenCalled();
    // The image pushed for the plan goes with it: no definition names it.
    expect(discardEngine).toHaveBeenCalledWith(expect.objectContaining({ engine }));
  });

  it('lets the operator into older bucket policies before it plans: the plan reads the state', async () => {
    const order: string[] = [];
    acquireOperatorKey.mockImplementation(async () => {
      order.push('admit');
      return operator;
    });
    reviewPlan.mockImplementation(async () => {
      order.push('plan');
      return reviewed;
    });
    askToApply.mockResolvedValue(false);

    await runApply(context);

    expect(order).toEqual(['admit', 'plan']);
    expect(acquireOperatorKey).toHaveBeenCalledWith(context);
  });

  it('hands the confirmed plan to the converge, which applies it unless the state changed', async () => {
    askToApply.mockResolvedValue(true);

    await runApply(context);

    expect(runOperatorApply).toHaveBeenCalledWith(context, expect.objectContaining({ operation: 'apply', confirmPlan: true, reviewed, engine }));
  });

  it('starts the blocked target and then ends with a failure when the up completed but the live grants still differ', async () => {
    askToApply.mockResolvedValue(true);
    runOperatorApply.mockResolvedValue({ completed: true, verified: false });

    await expect(runApply(context)).rejects.toMatchObject({ name: 'ActionEnded', exitCode: 1 });
    expect(startBlockedTarget).toHaveBeenCalledWith(context, operator, 'apply');
  });
});
