// review status:unreviewed

import { rerunReleaseCheck } from '../../lib/deploy/release-gate';
import { checkMark, crossMark, pc, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { discardEngine, type PublishedEngine, publishEngine } from '../../tasks/publish-engine';
import { verifyAfterApply } from '../../tasks/verify-after-apply';
import { confirm } from '../prompts/back';
import { endAction, type InfraContext, pointTo } from '../shared';
import { openDbEndpoints, prepareClose, removeExposureOverlay } from './db-exposure';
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
 * After a completed `up`, prove the live database privileges match what the program declares.
 * @returns false when they differ or could not be read
 */
async function verifyDatabase(context: InfraContext, secretKey: string): Promise<boolean> {
  const result = await verifyAfterApply({ appConfig: context.appConfig, secretKey, log: (msg) => console.info(pc.dim(msg)) });
  if (result.errors.length > 0) {
    console.error(
      `\n${warningMark} could not verify the live infrastructure after the up:\n${result.errors.map((error) => `  ✗ ${error}`).join('\n')}`,
    );
    console.error(pc.dim(`  Nothing is known to be wrong: run ${pointTo('preview')}.`));
  }
  if (result.problems.length > 0) {
    console.error(
      `\n${warningMark} pulumi reported success, but the live infrastructure still differs from the program:\n${result.problems.map((problem) => `  ✗ ${problem}`).join('\n')}`,
    );
    console.error(pc.dim('  Re-run with --debug-provider to capture the API calls.'));
  } else if (result.errors.length === 0) {
    console.info(`${checkMark} Database privileges verified.`);
  }
  for (const notice of result.notices) {
    console.warn(`${warningMark} ${notice}`);
    console.warn(
      pc.dim('  A PostgreSQL minor version arrives only through a maintenance: Scaleway console → Databases → the instance → Apply maintenance now.'),
    );
  }
  return result.ok;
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
  const { completed, declined } = await runOperatorApply(context, operator, {
    operation: 'apply',
    prepare: closeDbEndpoint,
    confirmPlan: true,
    reviewed,
    engine,
  });
  if (declined) return discard();
  // A failed `up` keeps its engine image: the definition may name it already, and the next apply's prune ages it out.
  if (!completed) endAction(1);
  const verified = await verifyDatabase(context, operator.secretKey);
  // It may wait minutes for the release PR's CI run to end.
  if (engine) await rerunReleaseCheck();
  // The `up` ran on the committed config: no ACL is left for an overlay to describe.
  removeExposureOverlay(context.environment);
  await startBlockedTarget(context, operator, 'apply').catch((error) =>
    console.warn(`${warningMark} Could not start the blocked target again (${errorMessage(error)}): ${pointTo('deploy-now')} does.`),
  );
  // A verified difference is reported, not a failure of the apply: the target still starts, and the exit code says to look.
  if (!verified) endAction(1);
}
