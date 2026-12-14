// review status:unreviewed

import { principalNames } from '../../lib/scaleway/principals';
import { crossMark, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { endAction, endsAction, type InfraContext, pointTo } from '../shared';
import { printInventory } from '../status';
import { printLaunchChecklist } from './install-checklist';
import { copyDeployKeyForMainJob, recordKeyRotation, runOperatorPart } from './install-operator-part';
import { type InstallMode, runOwnerMoment } from './install-owner-moment';
import { acquireOperatorKey } from './operator-unlock';
import { redeployAfterRotation } from './start-deploy';

/**
 * Install, resume or rotate a stack. A run that makes or replaces identities (a first install, an install that never minted its CI key, a key
 * rotation) starts with an Owner moment: the project and the identities, written with an Owner API key typed at the prompt. Everything else
 * (state, stack, passphrase, the first `pulumi up`, secret values) runs on a one-day operator key, which writes no IAM.
 * A rotation ends after its Owner moment; a resume that only re-syncs needs no Owner key.
 */
export async function runInstall(context: InfraContext, mode: InstallMode): Promise<void> {
  if (mode === 'resume') await printLaunchChecklist(context);
  // The operator key that stores the new deploy key's copy is asked before the Owner moment, which deletes the keys it replaces: no
  // prompt then stands between the delete and the copy.
  const rotationKey = mode === 'rotate-keys' ? await acquireOperatorKey(context) : undefined;
  const writesIdentities = mode === 'rotate-keys' || !context.hasCiKey;
  const moment = writesIdentities ? await runOwnerMoment(context, mode) : undefined;
  if (writesIdentities && !moment) return;
  const operatorKey = rotationKey ?? (await acquireOperatorKey(context));
  // An Owner key never writes the state: the rotation is recorded with the operator key. Its counter makes the deploys it starts (the live
  // release again, then the target) replace every machine, and none keeps the uploads key the rotation deleted. Those deploys run on the
  // main job's copy of the deploy key, which is replaced first: a failed copy ends the rotation before they start on the deleted key.
  if (mode === 'rotate-keys') {
    if (!moment?.ciKey.accessKey) endOnMissingDeployKey();
    if (!(await copyDeployKeyForMainJob(context, operatorKey, moment?.projectId ?? context.projectId, moment?.ciKey))) endAction(1);
    if (moment?.ciKey.purgeSkipped) endOnKeptDeployKeys(context, moment.ciKey.accessKey);
    if (moment?.keysKept) endOnKeptKeys();
    await recordKeyRotation(context, operatorKey);
    await redeployAfterRotation(context, operatorKey).catch((error) => {
      if (endsAction(error)) throw error;
      console.warn(`${warningMark} Could not start the deploy (${errorMessage(error)}): ${pointTo('deploy-now')} does.`);
    });
    // After a compromise the rotation is followed by a look at what an intruder may have left: the inventory, on the observer key and, for
    // the machines, the operator key.
    await printInventory({ ...context, operatorKey }).catch((error) =>
      console.warn(`${warningMark} Could not read the inventory (${errorMessage(error)}): ${pointTo('status')} shows it.`),
    );
  } else await runOperatorPart(context, operatorKey, moment);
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
