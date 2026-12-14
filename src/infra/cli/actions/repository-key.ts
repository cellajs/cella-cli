// review status:unreviewed

import { answersTo } from '../../lib/deploy/git-remote';
import { repositoryKeyName, repositoryUrl } from '../../lib/deploy/repository-key';
import { createSecretManagerClient, type SecretManagerClient, type SecretManagerSecret } from '../../lib/scaleway/scaleway-secret-manager';
import { runtimeFolder } from '../../lib/scaleway/secret-paths';
import { checkMark, crossMark, pc, warningMark } from '../../lib/utils/cli-output';
import { maskedSecret } from '../prompts/masked-secret';
import { asksPerson, confirmOrDefault, endAction, type InfraContext } from '../shared';
import { acquireOperatorKey, type OperatorKey } from './operator-unlock';

const tokenAdvice = 'Make a fine-grained GitHub token for this repository only, with "Contents: read" and nothing else, and an expiry.';

function runtimeSecretsOn(context: InfraContext, operator: OperatorKey): SecretManagerClient {
  return createSecretManagerClient({ secretKey: operator.secretKey, region: context.appConfig.s3.region, projectId: context.projectId });
}

/**
 * Store, replace or remove the read-only key a private repository is fetched with, in the runtime folder of this environment's
 * project, on the operator key. A scheduled run reads the environments file and the release tags with it, and the deploy writes it into the
 * builder's cloud-init. A key the repository does not answer is not stored. An empty answer removes a stored key, for a repository anyone
 * may read.
 */
export async function runRepositoryKey(context: InfraContext): Promise<void> {
  console.info(pc.dim(`\nrepository-key: lets a deploy fetch a private repository.\n  ${tokenAdvice}\n`));
  const secrets = runtimeSecretsOn(context, await acquireOperatorKey(context));
  const stored = await secrets.getSecretByName(repositoryKeyName, runtimeFolder);

  const key = (await maskedSecret({ message: `Repository read key${stored ? pc.dim(' (empty removes the stored key)') : ''}` })).trim();
  if (!key) {
    if (!stored) return console.info('No key given; nothing stored.');
    if (!(await confirmOrDefault({ message: `Remove the repository read key of ${context.environment}?`, default: false }))) return;
    await secrets.deleteSecret(stored.id);
    console.info(`${checkMark} Removed: ${context.environment} fetches without a key.`);
    return;
  }
  if (!(await storeKey(context, secrets, stored, key))) return endAction(1);
}

/**
 * Store a key once the repository answers to it, read without this machine's git login, which would answer in its place.
 * @returns false, said in a line, when the repository does not answer to it
 */
async function storeKey(context: InfraContext, secrets: SecretManagerClient, stored: SecretManagerSecret | undefined, key: string) {
  const repository = repositoryUrl();
  if (!(await answersTo(repository, key))) {
    console.error(`${crossMark} ${repository} did not answer to that key, so it is not stored.`);
    return false;
  }
  const container =
    stored ??
    (await secrets.ensureSecret({
      name: repositoryKeyName,
      path: runtimeFolder,
      description: "Read-only key of the app's repository, for the builder",
    }));
  await secrets.putSecretValue({ secretId: container.id, value: key, description: 'Set by the operator', disablePrevious: true });
  console.info(`${checkMark} Stored: the next scheduled run and build of ${context.environment} fetch with it.`);
  return true;
}

/**
 * Before a deploy starts, make sure it can read the repository: nothing to do for a repository anyone may read, one whose key is stored, or
 * one that could not be reached, which the deploy reports. A private one without a key gets it asked here.
 * @returns false when a deploy could not read the repository: no key given, one it refused, or no person to ask
 */
export async function settleRepositoryKey(context: InfraContext, operator: OperatorKey): Promise<boolean> {
  const repository = repositoryUrl();
  if ((await answersTo(repository, undefined)) !== false) return true;
  const secrets = runtimeSecretsOn(context, operator);
  const stored = await secrets.getSecretByName(repositoryKeyName, runtimeFolder);
  if ((stored?.version_count ?? 0) > 0) return true;
  const name = repository.replace(/^https:\/\//, '').replace(/\.git$/, '');
  console.info(
    `\n${warningMark} ${name} is private. A deploy reads it on Scaleway without your git login, so ${context.environment} needs a read key.`,
  );
  console.info(pc.dim(`  ${tokenAdvice}`));
  if (!asksPerson()) return false;
  const key = (await maskedSecret({ message: `Repository read key ${pc.dim('(empty skips the deploy)')}` })).trim();
  return key !== '' && (await storeKey(context, secrets, stored, key));
}
