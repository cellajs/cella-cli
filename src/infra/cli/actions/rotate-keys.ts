// review status:unreviewed

import { principalNames } from '../../lib/scaleway/principals';
import { checkMark, crossMark, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { endAction, type InfraContext, pointTo } from '../shared';
import { printInventory } from '../status';
import { copyDeployKeyForMainJob } from './install-operator-part';
import { runOwnerMoment } from './install-owner-moment';
import { acquireAdmittedOperatorKey } from './operator-apply';
import { recordRotationUnderLease, redeployAfterRotation } from './start-deploy';

/**
 * Rotate the keys of a stack: an Owner moment replaces the deploy key, the uploads key and the bucket keys, then the operator key records
 * the rotation and starts the deploys that replace every machine. An Owner key never writes the state: the rotation is recorded with the
 * operator key. Its counter makes the deploys it starts (the live release again, then the target) replace every machine, and none keeps the
 * uploads key the rotation deleted. Those deploys run on the main job's copy of the deploy key, which is replaced first: a failed copy ends
 * the rotation before they start on the deleted key.
 */
export async function runRotateKeys(context: InfraContext): Promise<void> {
  // Asked before the Owner moment, which deletes the keys it replaces: no prompt then stands between the delete and the copy.
  const operatorKey = await acquireAdmittedOperatorKey(context);
  const moment = await runOwnerMoment(context, {
    does: 'replaces the deploy, uploads and bucket keys',
    confirm: `Rotate the keys of ${context.environment}?`,
    remakeKeys: true,
  });
  if (!moment) return;
  if (!moment.ciKey.accessKey) endOnMissingDeployKey();
  if (!(await copyDeployKeyForMainJob(context, operatorKey, moment.projectId, moment.ciKey))) endAction(1);
  if (moment.ciKey.purgeSkipped) endOnKeptDeployKeys(context, moment.ciKey.accessKey);
  if (moment.keysKept) endOnKeptKeys();
  const rotations = await recordRotationUnderLease(
    context,
    operatorKey,
    'keys',
    `The keys were replaced, but no rotation was recorded: run ${pointTo('unlock')}, then ${pointTo('rotate-keys')} again.`,
  );
  console.info(
    `${checkMark} Rotation ${rotations.counter} recorded: the deploy that follows replaces every machine, the backend's with the new uploads key.`,
  );
  await redeployAfterRotation(context, operatorKey);
  // After a compromise the rotation is followed by a look at what an intruder may have left: the inventory, on the observer key and, for
  // the machines, the operator key.
  await printInventory({ ...context, operatorKey }).catch((error) =>
    console.warn(`${warningMark} Could not read the inventory (${errorMessage(error)}): ${pointTo('status')} shows it.`),
  );
}

/** End a rotation whose Owner key could not list the deploy application's keys: the lost key still works, and no rotation is recorded. */
function endOnKeptDeployKeys(context: InfraContext, kept: string): never {
  const application = principalNames(context.appConfig.slug, context.environment).ciDeploy;
  console.error(`${crossMark} The Owner key may not list API keys and deleted none: every key of ${application} but the new ${kept} still works.`);
  console.error(
    `  Delete them in the Scaleway console (IAM, Applications, ${application}, API keys), then run ${pointTo('rotate-keys')} again with a key that also holds IAMReadOnly.`,
  );
  return endAction(1);
}

/** End a rotation whose Owner moment made no new deploy key: the old one still works, and no rotation is recorded. */
function endOnMissingDeployKey(): never {
  console.error(`${crossMark} The deploy key was not replaced: the old deploy key still works.`);
  console.error(`  No rotation is recorded and no machine is replaced. Run ${pointTo('rotate-keys')} again.`);
  return endAction(1);
}

/** End a rotation whose uploads or bucket key step failed: the deploy key reads that key, the old one still works, and no rotation is recorded. */
function endOnKeptKeys(): never {
  console.error(`${crossMark} A key the deploy key reads was not replaced: the one a lost deploy key could read still works.`);
  console.error(`  No rotation is recorded and no machine is replaced. Clear the warning above, then run ${pointTo('rotate-keys')} again.`);
  return endAction(1);
}
