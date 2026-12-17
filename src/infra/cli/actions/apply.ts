// review:unreviewed

import { appDescription } from '../../lib/deploy/app-description';
import { applyNeeded, descriptionHash } from '../../lib/deploy/applied-engine';
import { bootDiagOn } from '../../lib/deploy/boot-diag';
import { describeChanges } from '../../lib/deploy/description-diff';
import { commitRefs } from '../../lib/deploy/git-remote';
import { rerunReleaseCheck } from '../../lib/deploy/release-gate';
import { commitName, sortedReleases } from '../../lib/deploy/target';
import type { KeyPair } from '../../lib/scaleway/operator-identity';
import { checkMark, crossMark, pc, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { discardEngine, type PublishedEngine, publishEngine } from '../../tasks/publish-engine';
import { confirm } from '../prompts/back';
import { confirmOrDefault, endAction, type InfraContext, pointTo } from '../shared';
import { endOnApplicationChanges } from './applications';
import { openDbEndpoints, prepareClose, removeExposureOverlay } from './db-exposure';
import { acquireAdmittedOperatorKey, runOperatorApply } from './operator-apply';
import { askToApply, reviewPlan } from './plan';
import { checkoutIsPast, reusedManifest } from './release-fit';
import { environmentTarget, startBlockedTarget } from './start-deploy';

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
  const openEndpoints = await openDbEndpoints(context, operator.secretKey);
  if (openEndpoints.length > 0 && !(await askToCloseDbEndpoint(openEndpoints))) return;
  // Under the apply's lease, right before its `up`: the endpoint goes over the database API, and the `up` then removes the ACL.
  const closeDbEndpoint = openEndpoints.length > 0 ? prepareClose(context) : undefined;
  // A missing IAM application would break the plan itself: the program looks up every application it names.
  await endOnApplicationChanges(context, operator);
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
  const { completed, declined, databaseFailed } = await runOperatorApply(context, operator, {
    operation: 'apply',
    prepare: closeDbEndpoint,
    confirmPlan: true,
    reviewed,
    engine,
  });
  if (declined) return discard();
  // A failed `up` keeps its engine image: the definition may name it already, and the next apply's prune ages it out.
  if (!completed) endAction(1);
  // It may wait minutes for the release PR's CI run to end.
  if (engine) await rerunReleaseCheck();
  // The `up` ran on the committed config: no ACL is left for an overlay to describe.
  removeExposureOverlay(context.environment);
  await startBlockedTarget(context, operator, 'apply').catch((error) =>
    console.warn(`${warningMark} Could not start the blocked target again (${errorMessage(error)}): ${pointTo('deploy-now')} does.`),
  );
  // A database the apply could not settle is reported, not a failure of the apply: the target still starts, and the exit code says to look.
  if (databaseFailed) endAction(1);
}

/** The target the newest run left waiting on an apply, with the description its manifest holds; none when it ended otherwise or has none. */
async function waitingRelease(
  context: InfraContext,
  key: KeyPair,
): Promise<{ sha: string; hash: string; describes: Record<string, unknown> } | undefined> {
  const diag = await bootDiagOn(context, key);
  const [run] = await diag.store.listRuns(1);
  const record = run ? await diag.store.currentRecord(run) : undefined;
  if (record?.outcome !== applyNeeded) return undefined;
  const manifest = await reusedManifest(context, diag, record.target);
  return manifest?.description && manifest.describes ? { sha: record.target, hash: manifest.description, describes: manifest.describes } : undefined;
}

/**
 * Before an apply builds its engine: when the newest run ended apply needed and its target's manifest holds the description, say whether
 * this checkout describes the app as the target does. When it does not, the target would wait again: a checkout past the target goes on, as
 * its apply serves a later release, and any other ends the action. Nothing is said when any of it cannot be read.
 */
async function checkWaitingRelease(context: InfraContext, key: KeyPair): Promise<void> {
  const waiting = await waitingRelease(context, key).catch(() => undefined);
  if (!waiting) return;
  const refs = await commitRefs();
  const name = commitName(refs, waiting.sha);
  // The schedule deploys the environment's target: a release that waited and was overtaken by a newer target is no longer what this apply serves.
  const target = await environmentTarget(context).catch(() => undefined);
  if (target && target.sha !== waiting.sha) {
    console.info(
      pc.dim(
        `${name} waited for an apply, and the target moved on to ${commitName(refs, target.sha)}: this apply publishes this checkout's description.`,
      ),
    );
    return;
  }
  const here = await appDescription();
  if (descriptionHash(here) === waiting.hash) {
    console.info(`${checkMark} This checkout describes the app as ${name} does: this apply publishes it and starts ${name} again.`);
    return;
  }
  const ref = sortedReleases(refs ?? []).find((release) => release.sha === waiting.sha)?.tag ?? waiting.sha;
  if (await checkoutIsPast(waiting.sha)) {
    console.info(`This checkout is past ${name}, which waits for an apply: this one serves the next release, and ${name} stays waiting.`);
    console.info(pc.dim(`  To deploy ${name} itself, apply from it: git switch --detach ${ref}`));
    return;
  }
  console.error(`${crossMark} ${name} waits for an apply, and this checkout describes the app otherwise than it does:`);
  console.error(`    ${describeChanges(here, waiting.describes).join(', ')}`);
  console.error(`  Check out ${ref} first: git switch --detach ${ref}, then apply from there.`);
  if (await confirmOrDefault({ message: 'Apply from this checkout anyway?', default: false })) return;
  return endAction(1);
}
