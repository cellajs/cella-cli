// review status:unreviewed

import { keyedApplications } from '../../lib/scaleway/declared-identities';
import { createApiKey, deleteApiKey, resolveApplicationIdByName } from '../../lib/scaleway/iam-client';
import type { KeyPair } from '../../lib/scaleway/operator-identity';
import { allPrincipalNames, appPrincipalNames } from '../../lib/scaleway/principals';
import { createProject, listProjects } from '../../lib/scaleway/scaleway-account';
import { ensureApplication } from '../../lib/scaleway/scaleway-iam';
import { createSecretManagerClient } from '../../lib/scaleway/scaleway-secret-manager';
import type { Environment } from '../../lib/stack/environment';
import { projectChoices, projectsOfOtherModes } from '../../lib/stack/project-per-mode';
import { changeMark, checkMark, pc, warningMark, withSpinner } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { planApplicationKey, writeApplicationKey } from '../../tasks/application-keys';
import { writeDeclaredPolicies } from '../../tasks/declared-policies';
import { setupCiKey } from '../../tasks/setup-ci-key';
import { confirm, select } from '../prompts/back';
import { forgetOwnerKey, rememberOperatorKey } from '../session';
import type { InfraContext } from '../shared';
import { autoAcceptDefaults, confirmOrDefault, inputOrDefault, pointTo } from '../shared';
import { ensureObserverForEnvironment } from './observer-key';
import { ensureOperatorForEnvironment } from './operators';
import { acquireOwnerKey } from './owner-key';

/** Result of the CI-deploy-key phase; empty strings when nothing was minted. */
export interface CiKeyResult {
  accessKey: string;
  secretKey: string;
  /** Set when the Owner key may not list the deploy application's keys: the ones made before this key still work. */
  purgeSkipped?: true;
}

/** What an Owner moment hands to the operator part of the same run. */
export interface OwnerMomentResult {
  projectId: string;
  ciKey: CiKeyResult;
  /** Set when the step of the uploads key or a bucket key failed: the key made before, which the deploy key reads, still works. */
  keysKept?: true;
}

/** Mint (or rotate) the deploy key, retrying on operator confirm. */
async function mintCiKey(
  ownerSecretKey: string,
  opts: { projectId: string; organizationId: string; appConfig: InfraContext['appConfig']; mode: string },
): Promise<CiKeyResult> {
  while (true) {
    try {
      const key = await setupCiKey({
        callerSecretKey: ownerSecretKey,
        organizationId: opts.organizationId,
        projectId: opts.projectId,
        slug: opts.appConfig.slug,
        mode: opts.mode,
      });
      return { accessKey: key.accessKey, secretKey: key.secretKey, purgeSkipped: key.purgeSkipped };
    } catch (error) {
      console.error(`\n${warningMark} Could not make the CI key: ${errorMessage(error)}`);
      if (!(await confirm({ message: 'Retry?', default: true }))) return { accessKey: '', secretKey: '' };
    }
  }
}

function printSummary(opts: { rotated: boolean; ciAccessKey: string; keptKeys: boolean }): void {
  if (opts.rotated && opts.ciAccessKey && opts.keptKeys) return;
  if (opts.ciAccessKey) console.info(`\n${checkMark} ${pc.bold(pc.greenBright(opts.rotated ? 'Keys rotated.' : 'Deploy keys created.'))}`);
  else console.info(`\n${warningMark} ${pc.bold(pc.yellowBright('Done, but the deploy key was not created.'))} Run ${pointTo('rotate-keys')}.`);
}

/** How long the operator key an install mints lives: within the day the session accepts. */
const installKeyHours = 23;

/**
 * Mint the one-day operator key the rest of the install runs on, with the Owner key: nobody makes one in the console. A failure is a
 * warning: the operator part then asks for a key.
 */
async function mintInstallOperatorKey(ownerSecretKey: string, opts: { organizationId: string; projectId: string; appSlug: string }): Promise<void> {
  const auth = { secretKey: ownerSecretKey };
  const { operator } = appPrincipalNames(opts.appSlug);
  try {
    const applicationId = await resolveApplicationIdByName(auth, opts.organizationId, operator);
    if (!applicationId) throw new Error(`the organization has no application '${operator}'`);
    const now = new Date();
    const key = await createApiKey(auth, {
      applicationId,
      description: `install ${now.toISOString().slice(0, 10)}`,
      defaultProjectId: opts.projectId,
      expiresAt: new Date(now.getTime() + installKeyHours * 3_600_000).toISOString(),
    });
    rememberOperatorKey({ accessKey: key.access_key, secretKey: key.secret_key }, { minted: true });
    console.info(`  ${checkMark} Operator key made for this install; it ends in ${installKeyHours} hours.`);
  } catch (error) {
    console.warn(`${warningMark} Could not make the operator key (${errorMessage(error)}): the install asks for one next.`);
  }
}

/** Offer to revoke the Owner API key typed for this moment: the last call that needs it. */
async function offerOwnerKeyRevoke(pair: KeyPair): Promise<void> {
  const revokeNow = autoAcceptDefaults()
    ? true
    : await confirm({
        message: 'Revoke the Owner key now?',
        default: true,
      });
  if (!revokeNow) {
    console.info(
      `\n${pc.dim('Reminder:')} revoke the Owner API key you pasted (${pair.accessKey}) if it was created for this install: console → IAM → API keys.`,
    );
    return;
  }
  try {
    await withSpinner('Revoking the Owner API key', () => deleteApiKey({ secretKey: pair.secretKey }, pair.accessKey));
    forgetOwnerKey();
    console.info(`${checkMark} Owner key revoked.`);
  } catch (error) {
    console.warn(
      `${warningMark} Could not revoke the key (${errorMessage(error)}). Delete it in the console: ${pc.underline('https://console.scaleway.com/iam/api-keys')}`,
    );
  }
}

/**
 * Pick or create this environment's Scaleway project when it has none yet, using the Owner API key. Every environment has a project of its own:
 * the project of another environment is listed and cannot be taken. The stack file gets the chosen id once the stack exists, later in this run.
 */
async function ensureProjectId(opts: { slug: string; mode: Environment; secretKey: string; organizationId: string }): Promise<string> {
  const { organizationId } = opts;
  const projects = await withSpinner('Loading Scaleway projects', () => listProjects(opts.secretKey, organizationId));
  const createChoice = '__create__';
  const offered = projectChoices(projects, opts.slug, projectsOfOtherModes(opts.mode), createChoice);
  const choice = await select<string>({
    message: `Scaleway project for ${opts.mode}`,
    default: offered.default,
    loop: false,
    choices: offered.choices,
  });
  let projectId = choice;
  if (choice === createChoice) {
    const name = await inputOrDefault({ message: 'New project name', default: opts.slug });
    const project = await createProject(opts.secretKey, { organizationId, name, description: 'Created by the infra CLI install wizard' });
    console.info(`  ${changeMark} Created project ${project.name} (${project.id})`);
    projectId = project.id;
  }
  process.env.SCW_DEFAULT_PROJECT_ID = projectId;
  return projectId;
}

/** What one Owner moment does beyond the identities every one writes: an install's or a rotation's. */
export interface OwnerMomentSteps {
  /** What the sign-in line says the moment does. */
  does: string;
  /** Asked once the project is known; a no ends the moment before it writes anything. */
  confirm?: string;
  /** Make every key of the keyed applications anew, as a rotation does. */
  remakeKeys?: boolean;
  /** Mint the one-day operator key the rest of an install runs on. */
  mintOperatorKey?: boolean;
}

/**
 * An Owner moment: the project and every identity, written with an Owner API key typed at the prompt and checked as every Owner action
 * checks one, and nothing else runs on it (no Pulumi, no state, no value of the app's). The uploads application with its policy and key
 * (in the runtime folder), the deploy key (its copy for the main job), and the app's operators and observer: created when the app has
 * none, else given this environment's project in place; the observer's key goes to this machine's env files. Undefined when declined.
 */
export async function runOwnerMoment(context: InfraContext, steps: OwnerMomentSteps): Promise<OwnerMomentResult | undefined> {
  const { appConfig } = context;
  const environment = context.environment;
  console.info(pc.dim(`\n→ Account owner sign-in: ${steps.does}.`));
  const ownerKey = await acquireOwnerKey({
    names: allPrincipalNames(appConfig, environment),
    projectId: context.projectId || undefined,
    slug: appConfig.slug,
    mode: environment,
  });
  const { organizationId } = ownerKey;
  const pair: KeyPair = { accessKey: ownerKey.accessKey, secretKey: ownerKey.secretKey };
  const projectId =
    context.projectId || (await ensureProjectId({ slug: appConfig.slug, mode: environment, secretKey: pair.secretKey, organizationId }));
  if (steps.confirm && !(await confirmOrDefault({ message: steps.confirm, default: true }))) return undefined;

  // The uploads and bucket keys go to the runtime folder, where the deploy composes them into the env files; a rotation makes them anew.
  let keysKept = false;
  const registry = { slug: appConfig.slug, mode: environment };
  for (const keyed of keyedApplications({ ...registry, projectId })) {
    console.info(`\n→ ${keyed.key.label}`);
    try {
      const auth = { secretKey: pair.secretKey };
      await ensureApplication({ ...registry, callerSecretKey: pair.secretKey, projectId, organizationId }, keyed);
      await writeDeclaredPolicies(auth, organizationId, [keyed.policy]);
      const secrets = createSecretManagerClient({ secretKey: pair.secretKey, region: appConfig.s3.region, projectId });
      const planned = await planApplicationKey({ auth, secrets, organizationId, key: keyed.key });
      const step = steps.remakeKeys ? { ...planned, change: 'make' as const } : planned;
      await writeApplicationKey({ auth, secrets, organizationId, projectId, step });
    } catch (error) {
      keysKept = true;
      console.warn(`${warningMark} ${keyed.key.label} incomplete: ${errorMessage(error)}. Run ${pointTo('identities')}.`);
    }
  }

  console.info('\n→ Deploy key');
  const ciKey = await mintCiKey(pair.secretKey, { projectId, organizationId, appConfig, mode: environment });
  console.info('\n→ Operators');
  await ensureOperatorForEnvironment({ ...context, projectId }, ownerKey, projectId);
  if (steps.mintOperatorKey) await mintInstallOperatorKey(pair.secretKey, { organizationId, projectId, appSlug: appConfig.appSlug });

  // A new observer reaches the projects the operator does, so it follows the operator.
  console.info('\n→ Observer');
  await ensureObserverForEnvironment({ ...context, projectId }, ownerKey, projectId).catch((error) =>
    console.warn(`${warningMark} Observer incomplete: ${errorMessage(error)}. Run ${pointTo('identities')}.`),
  );

  printSummary({ rotated: Boolean(steps.remakeKeys), ciAccessKey: ciKey.accessKey, keptKeys: keysKept || Boolean(ciKey.purgeSkipped) });
  // Revoking is the moment's last call: a key may delete itself, and nothing after this needs it.
  await offerOwnerKeyRevoke(pair);
  return { projectId, ciKey, ...(keysKept ? { keysKept: true as const } : {}) };
}
