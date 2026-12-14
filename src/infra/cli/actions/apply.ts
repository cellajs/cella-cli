// review status:unreviewed

import { crossMark, pc, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { discardEngine, type PublishedEngine, publishEngine } from '../../tasks/publish-engine';
import { confirm } from '../prompts/back';
import { endAction, type InfraContext, pointTo } from '../shared';
import { openDbEndpoints, prepareClose, removeExposureOverlay } from './db-exposure';
import { dropKeptPassphrase } from './drop-passphrase';
import { endOnIdentityChanges } from './identity';
import { acquireAdmittedOperatorKey, runOperatorApply } from './operator-apply';
import { askToApply, reviewPlan } from './plan';
import { checkWaitingRelease } from './releases';
import { startBlockedTarget } from './start-deploy';

/**
 * End the action while the database has a public endpoint, before an install's resume runs `pulumi up`. The committed stack config never
 * records an open endpoint: its plan keeps the endpoint, which the program never declares, and deletes the ACL.
 */
export async function endOnOpenDbEndpoint(context: InfraContext, secretKey: string): Promise<void> {
  const open = await openDbEndpoints(context, secretKey);
  if (open.length === 0) return;
  console.error(
    `${crossMark} Public DB endpoint ${open.join(', ')} is open, and a pulumi up would remove its ACL. Close it with ${pointTo('db-close')}, then run it again.`,
  );
  endAction(1, { fix: 'db-close' });
}

/** Ask whether this apply closes the open endpoint: its `up` deletes the ACL, so the apply closes the endpoint first or does not run. */
async function askToCloseDbEndpoint(open: string[]): Promise<boolean> {
  console.warn(`${warningMark} Public DB endpoint ${open.join(', ')} is open. An apply removes its ACL, so this one closes the endpoint first.`);
  if (await confirm({ message: 'Close the endpoint and go on with the apply?', default: true })) return true;
  console.info(`Left open; nothing applied. ${pointTo('db-close')} closes it.`);
  return false;
}

/**
 * Publish the engine image of this checkout, plan, ask, then one `pulumi up` with the operator key in SCW_* env, for changes to privileged
 * resources (DB, VPC, private network, buckets, DNS, the main job and its engine) the read-only CI key cannot make.
 * The declared applications and their policies are IAM, written by `pnpm cella infra identities` with an Owner API key, never by this apply.
 * The plan is made before the lease is taken, so it is taken only for a plan the operator said yes to.
 */
export async function runApply(context: InfraContext): Promise<void> {
  console.info(pc.dim('\napply: plan what differs between code and live stack and apply it.\n'));

  // The plan is made before the lock, so the operator says yes before anything is held; the lock comes with the `up`.
  const operator = await acquireAdmittedOperatorKey(context);
  // Before anything runs Pulumi, the close of an open endpoint included.
  await dropKeptPassphrase(context, operator);
  const openEndpoints = await openDbEndpoints(context, operator.secretKey);
  if (openEndpoints.length > 0 && !(await askToCloseDbEndpoint(openEndpoints))) return;
  // Under the apply's lease, right before its `up`: the endpoint goes over the database API, and the `up` then removes the ACL.
  const closeDbEndpoint = openEndpoints.length > 0 ? prepareClose(context) : undefined;
  // A missing identity would break the plan itself: the program looks up every application it names.
  await endOnIdentityChanges(context, operator);
  // A release waiting on an apply deploys only on the description of its own checkout: another one ends the action before the build.
  await checkWaitingRelease(context, operator);
  // Built and pushed before the plan, so the plan shows the main job's new image: until the `up` names it, nothing runs it.
  let engine: PublishedEngine | undefined;
  try {
    engine = await publishEngine({ appConfig: context.appConfig, projectId: context.projectId, secretKey: operator.secretKey });
  } catch (error) {
    console.error(`${crossMark} The engine image could not be published (${errorMessage(error)}). Nothing applied.`);
    return endAction(1);
  }
  if (!engine) {
    console.warn(`${warningMark} The registry has no namespace yet: this apply makes it, and the next one publishes the engine the main job runs.`);
  }
  const reviewed = await reviewPlan(context, operator, { engineImage: engine?.image });
  // A declined plan leaves no engine image behind: no definition names the one pushed for it.
  const discard = () => (engine ? discardEngine({ appConfig: context.appConfig, secretKey: operator.secretKey, engine }) : undefined);
  if (!(await askToApply(context.environment))) {
    await discard();
    console.info('Declined; nothing applied.');
    return;
  }

  console.warn(`${pc.yellow(pc.bold('⚠  Keep this terminal open.'))} ${pc.dim('If it stops, run it again.')}`);

  // An established stack recovers from an interruption by running the apply again; the first-provisioning marker is the install's alone.
  // `pnpm cella infra --debug-provider` (or INFRA_DEBUG_PROVIDER=true) keeps the engine and provider log of the up under cella/infra/.debug/ for a post-mortem.
  const debugProvider = process.argv.includes('--debug-provider') || process.env.INFRA_DEBUG_PROVIDER === 'true';
  const { completed, verified, declined } = await runOperatorApply(context, {
    operation: 'apply',
    prepare: closeDbEndpoint,
    confirmPlan: true,
    reviewed,
    verifyAfter: true,
    debugProvider,
    engine,
  });
  if (declined) return discard();
  // A failed `up` keeps its engine image: the definition may name it already, and the next apply's prune ages it out.
  if (!completed) endAction(1);
  // The `up` ran on the committed config: no ACL is left for an overlay to describe.
  removeExposureOverlay(context.environment);
  await startBlockedTarget(context, operator, 'apply').catch((error) =>
    console.warn(`${warningMark} Could not start the blocked target again (${errorMessage(error)}): ${pointTo('deploy-now')} does.`),
  );
  // A verified difference is reported, not a failure of the apply: the target still starts, and the exit code says to look.
  if (verified === false) endAction(1);
}
