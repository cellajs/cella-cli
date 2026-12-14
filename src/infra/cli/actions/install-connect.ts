// review status:unreviewed

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { machineEnvEntries, requiredWithoutValue } from '../../lib/deploy/machine-env';
import { defaultRule, environmentsFile, parseEnvironmentsFile } from '../../lib/deploy/target';
import { byMaker, runtimeSecrets } from '../../lib/runtime-secrets';
import { createSecretManagerClient } from '../../lib/scaleway/scaleway-secret-manager';
import { runtimeFolder } from '../../lib/scaleway/secret-paths';
import { changeMark, checkMark, crossMark, pc, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { repoRoot } from '../../lib/utils/paths';
import { seedOperatorSecrets } from '../../tasks/seed-operator-secrets';
import { input } from '../prompts/back';
import { ActionEnded, asksPerson, autoAcceptDefaults, confirmOrDefault, endAction, type InfraContext, pointTo } from '../shared';
import { defaultBranch, environmentsTarget, gitFileState, newestReleaseTag, printLaunchChecklist } from './install-checklist';
import { acquireOperatorKey, type OperatorKey } from './operator-unlock';
import { settleRepositoryKey } from './repository-key';
import { runStartDeploy } from './start-deploy';

/** Give an environment that deploys a branch its line in the environments file, unless it has one or the file does not parse. */
function addEnvironmentsLine(environment: string, branch: string): void {
  if (defaultRule(environment)) return;
  const path = join(repoRoot, environmentsFile);
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  try {
    if (parseEnvironmentsFile(text).has(environment)) return;
  } catch (error) {
    console.warn(`${warningMark} ${errorMessage(error)}: ${environment} gets no line there.`);
    return;
  }
  const line = `${environment} branch:${branch}`;
  writeFileSync(path, `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${line}\n`);
  console.info(`  ${changeMark} ${environmentsFile}: ${line}`);
}

/**
 * Name the files the operator commits to the default branch while the stack file is not pushed: the stack file, and the environments line
 * of an environment that deploys a branch. Every checkout and the scheduled runs read the environment from there. The CLI runs no git command
 * here, as a protected default branch refuses a push and a commit belongs to the operator's branch and checks.
 */
export function printConnectStep(environment: string): void {
  const stackFile = `cella/infra/Pulumi.${environment}.yaml`;
  const state = gitFileState(stackFile);
  if (state === 'pushed' || state === 'missing') return;
  const base = defaultBranch();
  addEnvironmentsLine(environment, base);
  const files = [stackFile, ...(defaultRule(environment) ? [] : [environmentsFile])].filter(
    (file) => !['pushed', 'missing'].includes(gitFileState(file)),
  );
  console.info(`\n${changeMark} Connect: commit ${files.join(' and ')} to ${base}, through a pull request where ${base} is protected.`);
  console.info(pc.dim(`  The scheduled runs and every other checkout read ${environment} from ${base}.`));
}

/** The admin email, required at a first install so the first deploy cannot end blocked on it; `--defaults` takes INFRA_ADMIN_EMAIL. */
export async function askAdminEmail(): Promise<string> {
  const message = 'Admin email (the first account, signs in with a magic link)';
  const fromEnv = process.env.INFRA_ADMIN_EMAIL?.trim();
  if (autoAcceptDefaults()) {
    if (!fromEnv?.includes('@')) {
      console.error(`${crossMark} Under --defaults the admin email comes from INFRA_ADMIN_EMAIL, which holds no email address: set it there.`);
      return endAction(1);
    }
    console.info(pc.dim(`  [defaults] ${message} -> ${fromEnv}`));
    return fromEnv;
  }
  const email = await input({ message, default: fromEnv, validate: (value) => value.includes('@') || 'An email address, with an @.' });
  return email.trim();
}

/**
 * Before a first deploy, ask the admin email while it is not stored, and name every other required runtime value without one, as a deploy
 * waits for each.
 * @returns false while a required value is unset
 */
async function settleRequiredValues(context: InfraContext, operator: OperatorKey): Promise<boolean> {
  const { appConfig, projectId } = context;
  const region = appConfig.s3.region;
  const secrets = createSecretManagerClient({ secretKey: operator.secretKey, region, projectId });
  const unset = async () => requiredWithoutValue(machineEnvEntries(appConfig), await secrets.listSecretsUnder(runtimeFolder));
  let missing = await unset();
  const admin = runtimeSecrets.find((secret) => secret.id === 'adminEmail');
  if (admin && asksPerson() && missing.some((entry) => entry.secretName === admin.secretName)) {
    await seedOperatorSecrets({ secretKey: operator.secretKey, projectId, region, values: { adminEmail: await askAdminEmail() }, log: () => {} });
    console.info(`${checkMark} Stored ${admin.envVar}.`);
    missing = await unset();
  }
  if (missing.length === 0) return true;
  console.info(`\n${warningMark} A deploy of ${context.environment} waits for required values:`);
  for (const { maker, envVars } of byMaker(missing.map((entry) => entry.envVar))) console.info(`  ${pointTo(maker)} stores ${envVars.join(', ')}`);
  return false;
}

/**
 * The end of an install of an environment that never deployed. It first settles what a deploy needs and the install can see before one
 * starts: the repository read key of a private repository, and the required runtime values. Production deploys releases: without one it
 * waits for the first. With one, or for an environment that deploys a branch, the install offers the first deploy and follows it. The
 * checklist closes it.
 */
export async function offerFirstDeploy(context: InfraContext): Promise<void> {
  const { environment } = context;
  const operator = await acquireOperatorKey(context);
  const ready = (await settleRepositoryKey(context, operator)) && (await settleRequiredValues(context, operator));
  const releases = defaultRule(environment)?.kind === 'releases';
  const target = releases ? await newestReleaseTag() : environmentsTarget(environment)?.replace(/^branch:/, '');
  if (!ready) {
    console.info(pc.dim(`  The first deploy waits until then: ${pointTo('deploy-now')} starts it.`));
  } else if (releases && target === null) {
    console.info(
      `\n${checkMark} ${environment} is installed. Publish your first release: merge the release PR; the first scheduled run deploys it within a minute, and ${pc.cyan('pnpm cella infra')} shows how it went.`,
    );
  } else if (target && (await confirmOrDefault({ message: `Deploy ${target} now and follow it?`, default: true }))) {
    try {
      await runStartDeploy(context, { asked: true });
    } catch (error) {
      // A first deploy that ends blocked or failed is read in `logs`; the install itself is done.
      if (!(error instanceof ActionEnded)) throw error;
      console.warn(`${warningMark} The first deploy did not end deployed: ${pointTo('logs')} says why. The install itself is done.`);
    }
  }
  await printLaunchChecklist(context);
}
