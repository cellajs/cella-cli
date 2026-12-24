// review:unreviewed

import {
  durableKeyLife,
  endingKeyMinutes,
  formatBearer,
  type KeyDescription,
  type KeyPair,
  organizationIdOfKey,
  type PrincipalRole,
  requireIamManager,
} from '../../lib/scaleway/operator-keys';
import { allPrincipalNames } from '../../lib/scaleway/principals';
import { scwGaveNoVerdict } from '../../lib/scaleway/scw-fetch';
import { checkMark, pc, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { keyPairPrompt } from '../prompts/key-pair';
import { forgetOwnerKey, rememberedOwnerKey, rememberOwnerKey } from '../session';
import { endAction, type InfraContext } from '../shared';

export interface OwnerKey extends KeyPair {
  organizationId: string;
  /** Who bears the key, as IAM described it when the key was checked. */
  bearer: KeyDescription;
}

/**
 * An Owner API key for every action that writes IAM: an Owner moment of an install or a rotation, the operator key, the IAM update. It is
 * typed at the prompt, never read from the environment.
 * The bearer is validated first: an organization Owner, or a principal holding IAMManager; an application the engine created is rejected by name.
 * The key is used as it is: an Owner moment runs no Pulumi and no child process. A durable key (`durableKeyLife`) is rejected, as it would
 * write IAM from every address between Owner moments, and so is one about to end (`endingKeyMinutes`). Every failure names the fix and
 * exits before the stack is touched.
 * A key typed at the prompt is kept in memory for this run of the CLI, so a menu session asks once; every action validates it again.
 * The stack's project is empty before a first install, which picks the project with the key. `why` is printed first when given.
 */
export async function acquireOwnerKey(
  stack: Pick<InfraContext, 'environment' | 'projectId'> & { appConfig: { slug: string; appSlug: string } },
  why?: string,
): Promise<OwnerKey> {
  const names = allPrincipalNames(stack.appConfig, stack.environment);
  const projectId = stack.projectId || undefined;
  if (why) console.info(pc.dim(`${why} It takes your Owner key.`));
  // A key typed earlier in this run is used again, and validated again below: it may have been revoked since.
  const remembered = rememberedOwnerKey();
  const pair =
    remembered ??
    (await keyPairPrompt({
      label: 'Owner key',
      howto: 'Paste a key of your own that expires within hours.',
    }));

  let organizationId: string;
  try {
    organizationId = await organizationIdOfKey(pair, projectId);
  } catch (error) {
    if (scwGaveNoVerdict(error)) endWithoutVerdict(error);
    forgetOwnerKey();
    console.error(
      `${warningMark} Could not resolve the organization id (${errorMessage(error)}). Set SCW_DEFAULT_ORGANIZATION_ID (.env) and re-run.`,
    );
    endAction(1);
  }
  let desc: KeyDescription;
  let role: PrincipalRole;
  try {
    ({ desc, role } = await requireIamManager({ pair, names, organizationId }));
  } catch (error) {
    if (scwGaveNoVerdict(error)) endWithoutVerdict(error);
    forgetOwnerKey();
    console.error(`${warningMark} ${errorMessage(error)}`);
    endAction(1);
  }
  const life = durableKeyLife(desc);
  if (life) {
    forgetOwnerKey();
    console.error(
      `${warningMark} This key would write IAM from every address ${life}, so an Owner moment rejects it. Make one that expires within hours (console → your user → API keys → Generate API key, with an expiration), and revoke it after.`,
    );
    endAction(1);
  }
  const minutes = endingKeyMinutes(desc);
  if (minutes !== undefined) {
    forgetOwnerKey();
    console.error(
      `${warningMark} This key ends in ${minutes} min, and an Owner moment must not lose its key halfway. Make one that expires within hours.`,
    );
    endAction(1);
  }
  console.info(`${checkMark} ${formatBearer(desc, role)}`);
  rememberOwnerKey(pair);
  if (remembered) console.info(pc.dim('Using the Owner API key typed earlier in this session.'));
  return { ...pair, organizationId, bearer: desc };
}

/** End the action on a check Scaleway gave no verdict on: the key was not rejected, so a key the run holds stays for the retry. */
function endWithoutVerdict(error: unknown): never {
  console.error(`${warningMark} Could not reach Scaleway to check the Owner key (${errorMessage(error)}).`);
  if (rememberedOwnerKey()) console.error(pc.dim('  Scaleway did not reject it: the key is kept for this run.'));
  return endAction(1);
}

let revokeReminderShown = false;

/**
 * Reminder after an action whose Owner API key was typed at the prompt: the CLI cannot revoke a key it did not create. Printed once per run of
 * the CLI, as the key stays in memory for the actions that follow.
 */
export function printRevokeReminder(): void {
  if (revokeReminderShown) return;
  revokeReminderShown = true;
  console.info(
    `\n${pc.dim('Reminder:')} the Owner API key you pasted stays valid, and this session keeps it in memory until you quit. Revoke it in the console (IAM → API keys) when you are done, if it was created for this.`,
  );
}
