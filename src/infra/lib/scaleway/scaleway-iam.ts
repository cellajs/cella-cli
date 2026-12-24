// review:unreviewed

import { changeMark, checkMark, tildeMark } from '../utils/cli-output';
import { errorMessage } from '../utils/errors';
import {
  createApiKey,
  deleteApiKey,
  findPolicy,
  type IamPolicy,
  iamBase,
  listApiKeys,
  listOrganizationPolicies,
  resolveApplicationIdByName,
} from './iam-client';
import { environmentPrincipalName, principalNames, principalTags } from './principals';
import { type ScwAuth, scwErrorStatus, scwFetch, scwSend } from './scw-fetch';

/** A Scaleway permissions_denied error (403), regardless of resource. */
function isPermissionDenied(error: unknown): boolean {
  return scwErrorStatus(error) === 403 || (error instanceof Error && /permissions_denied/.test(error.message));
}

/** A Scaleway already-exists conflict (409 / duplicate name). */
function isAlreadyExists(error: unknown): boolean {
  return scwErrorStatus(error) === 409 || (error instanceof Error && /already.?exists|duplicate/i.test(error.message));
}

interface ScwApp {
  id: string;
  name: string;
}

/** A single IAM policy rule, scoped to either a project or the organization. */
export interface PolicyRule {
  permission_set_names: readonly string[];
  project_ids?: string[];
  organization_id?: string;
  /** CEL condition narrowing the rule. Conditions only narrow an allow: one unconditioned policy on the same principal bypasses every condition. */
  condition?: string;
}

/** Per-application differences in the scoped IAM application, policy, and API key flow. */
export interface ScopedKeyConfig {
  /** Application/policy name suffix and API-key description prefix, e.g. `ci-deploy`. */
  suffix: string;
  /** Human-readable IAM application description. */
  appDescription: string;
  /** Human-readable IAM policy description. */
  policyDescription: string;
  /** Builds the policy rules once the organization id is known. */
  buildRules: (ctx: { projectId: string; organizationId: string }) => PolicyRule[];
}

export interface ProvisionScopedKeyOptions {
  auth: ScwAuth;
  organizationId: string;
  projectId: string;
  slug: string;
  /** Deploy mode (`production` / `staging`): names the application `<slug>-<mode>-<suffix>`, tags it, and enrolls it in the `<slug>-<mode>` IAM group. */
  mode?: string;
  /** Injected for tests; defaults to console.info. */
  log?: (msg: string) => void;
}

export interface ScopedKeyResult {
  accessKey: string;
  secretKey: string;
  applicationId: string;
  organizationId: string;
  /** Set when the caller may not list the application's keys: the keys made before this one were not deleted and still work. */
  purgeSkipped?: true;
}

/**
 * Make an application when it does not exist and enroll it in the environment's group, which carries no grants (console navigation, and
 * teardown enumerates its members). Logs only a creation.
 */
export async function ensureApplication(
  opts: ProvisionScopedKeyOptions,
  application: { suffix: string; description: string },
): Promise<{ id: string; name: string }> {
  const { auth, organizationId, slug, mode } = opts;
  const log = opts.log ?? ((msg) => console.info(msg));
  const name = mode ? environmentPrincipalName(slug, mode, application.suffix) : `${slug}-${application.suffix}`;
  const existingId = await resolveApplicationIdByName(auth, organizationId, name);
  const app: ScwApp = existingId
    ? { id: existingId, name }
    : await scwFetch<ScwApp>(auth, 'POST', `${iamBase}/applications`, {
        name,
        organization_id: organizationId,
        description: application.description,
        ...(mode ? { tags: principalTags(slug, mode) } : {}),
      });
  if (!existingId) log(`  ${changeMark} Created IAM application: ${app.name} (${app.id})`);
  if (mode) {
    await ensureGroupMembership({ auth, organizationId, slug, mode, applicationId: app.id, log }).catch((error) => {
      log(`  ${tildeMark} Group enrollment skipped: ${errorMessage(error)}`);
    });
  }
  return app;
}

/**
 * Write an application's policy anew, so its rules match the current ones. Scaleway splits IAM rights: IAMManager writes but cannot read
 * (that needs IAMReadOnly), so a write-only key creates directly and tolerates a 409.
 */
async function writeApplicationPolicy(
  opts: ProvisionScopedKeyOptions,
  app: { id: string; name: string },
  policy: { description: string; rules: PolicyRule[] },
): Promise<void> {
  const { auth, organizationId } = opts;
  const log = opts.log ?? ((msg) => console.info(msg));
  const policyName = `${app.name}-policy`;
  try {
    const existingId = (await findPolicy(auth, organizationId, policyName))?.id;
    if (existingId) {
      await scwSend(auth, 'DELETE', `${iamBase}/policies/${existingId}`);
      log(`  ${tildeMark} Removed existing policy: ${policyName} (recreating with current rules)`);
    }
  } catch (error) {
    if (!isPermissionDenied(error)) throw error;
    log(`  ${tildeMark} Cannot list policies (IAMManager without IAMReadOnly): creating '${policyName}' directly`);
  }
  try {
    await scwFetch<IamPolicy>(auth, 'POST', `${iamBase}/policies`, {
      name: policyName,
      organization_id: organizationId,
      application_id: app.id,
      description: policy.description,
      rules: policy.rules,
    });
    log(`  ${changeMark} Created IAM policy: ${policyName}`);
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    log(`  ${checkMark} Policy ${policyName} already exists: kept as-is (rules refresh needs IAMReadOnly)`);
  }
}

/**
 * Create an application's key, then delete the keys beside it. Created first: Scaleway reveals each secret only at creation, and
 * purge-then-create leaves the principal keyless when the creation fails.
 */
async function createApplicationKey(
  opts: ProvisionScopedKeyOptions,
  app: { id: string },
  suffix: string,
): Promise<Pick<ScopedKeyResult, 'accessKey' | 'secretKey' | 'purgeSkipped'>> {
  const { auth, organizationId, projectId } = opts;
  const log = opts.log ?? ((msg) => console.info(msg));
  const description = `${suffix}: rotated ${new Date().toISOString().slice(0, 10)}`;
  const apiKey = await createApiKey(auth, { applicationId: app.id, description, defaultProjectId: projectId });
  log(`  ${changeMark} Created API key: ${apiKey.access_key}`);
  const created = { accessKey: apiKey.access_key, secretKey: apiKey.secret_key };
  try {
    for (const key of await listApiKeys(auth, organizationId, app.id)) {
      if (key.access_key === apiKey.access_key) continue;
      await deleteApiKey(auth, key.access_key);
      log(`  ${tildeMark} Removed orphan API key: ${key.access_key}`);
    }
  } catch (error) {
    if (!isPermissionDenied(error)) throw error;
    log(`  ${tildeMark} Cannot list API keys (IAMManager without IAMReadOnly): skipping the orphan purge`);
    return { ...created, purgeSkipped: true };
  }
  return created;
}

/**
 * Provision (or rotate) a key that is an application, its policy and one API key: the deploy key, the operator, the observer, a managed key.
 * Scaleway reveals `secret_key` only at creation, so the caller must persist it immediately.
 */
export async function provisionScopedKey(opts: ProvisionScopedKeyOptions, config: ScopedKeyConfig): Promise<ScopedKeyResult> {
  const app = await ensureApplication(opts, { suffix: config.suffix, description: config.appDescription });
  await writeApplicationPolicy(opts, app, {
    description: config.policyDescription,
    rules: config.buildRules({ projectId: opts.projectId, organizationId: opts.organizationId }),
  });
  const key = await createApplicationKey(opts, app, config.suffix);
  return { ...key, applicationId: app.id, organizationId: opts.organizationId };
}

/** An IAM group as the API lists it, with its members. */
interface ScwGroup {
  id: string;
  name: string;
  application_ids?: string[];
  user_ids?: string[];
}

/** An IAM group of the organization by name, or undefined. */
export async function findGroup(auth: ScwAuth, organizationId: string, name: string): Promise<ScwGroup | undefined> {
  const { groups = [] } = await scwFetch<{ groups?: ScwGroup[] }>(
    auth,
    'GET',
    `${iamBase}/groups?organization_id=${organizationId}&name=${encodeURIComponent(name)}&page_size=20`,
  );
  return groups.find((group) => group.name === name);
}

/**
 * Make an IAM group when it does not exist. Logs only a creation. A write-only key (IAMManager without IAMReadOnly) creates directly and
 * tolerates the duplicate; undefined when the group can then be neither found nor made.
 */
export async function ensureGroup(opts: {
  auth: ScwAuth;
  organizationId: string;
  name: string;
  description: string;
  tags?: string[];
  log?: (msg: string) => void;
}): Promise<ScwGroup | undefined> {
  const log = opts.log ?? ((msg) => console.info(msg));
  let group: ScwGroup | undefined;
  try {
    group = await findGroup(opts.auth, opts.organizationId, opts.name);
  } catch (error) {
    if (!isPermissionDenied(error)) throw error;
  }
  if (group) return group;
  try {
    group = await scwFetch<ScwGroup>(opts.auth, 'POST', `${iamBase}/groups`, {
      name: opts.name,
      organization_id: opts.organizationId,
      description: opts.description,
      tags: opts.tags ?? [],
    });
    log(`  ${changeMark} Created IAM group: ${opts.name}`);
    return group;
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    return findGroup(opts.auth, opts.organizationId, opts.name);
  }
}

/**
 * Add an application to a group that does not list it. Needs IAM write.
 * @returns False when the group lists it already.
 */
export async function addApplicationToGroup(auth: ScwAuth, group: ScwGroup, applicationId: string): Promise<boolean> {
  if ((group.application_ids ?? []).includes(applicationId)) return false;
  try {
    await scwFetch<ScwGroup>(auth, 'POST', `${iamBase}/groups/${group.id}/add-member`, {
      application_id: applicationId,
    });
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
  }
  return true;
}

/** Ensure the `<slug>-<mode>` IAM group exists and contains the application. Never a policy principal: a group policy would grant every member. */
async function ensureGroupMembership(opts: {
  auth: ScwAuth;
  organizationId: string;
  slug: string;
  mode: string;
  applicationId: string;
  log?: (msg: string) => void;
}): Promise<void> {
  const groupName = principalNames(opts.slug, opts.mode).group;
  const group = await ensureGroup({
    auth: opts.auth,
    organizationId: opts.organizationId,
    name: groupName,
    description: `All ${opts.slug} ${opts.mode} IAM applications (managed by cella-infra; organizational only, never attach policies)`,
    tags: principalTags(opts.slug, opts.mode),
    log: opts.log,
  });
  if (!group) return;
  const log = opts.log ?? ((msg) => console.info(msg));
  if (await addApplicationToGroup(opts.auth, group, opts.applicationId)) log(`  ${checkMark} Enrolled in IAM group ${groupName}`);
}

/** IAM principal inventory for one app and mode, from the per-mode group's members. Drives teardown, so nothing is deleted by name-guessing. */
export async function listManagedPrincipals(opts: {
  auth: ScwAuth;
  organizationId: string;
  slug: string;
  mode: string;
}): Promise<{ group?: ScwGroup; applications: ScwApp[] }> {
  const names = principalNames(opts.slug, opts.mode);
  const group = await findGroup(opts.auth, opts.organizationId, names.group);
  const applications: ScwApp[] = [];
  const seen = new Set<string>();
  for (const id of group?.application_ids ?? []) {
    if (seen.has(id)) continue;
    seen.add(id);
    const app = await scwFetch<ScwApp>(opts.auth, 'GET', `${iamBase}/applications/${id}`);
    applications.push(app);
  }
  return { group, applications };
}

/** Delete one application with its API keys and bound policies. Requires IAMManager plus IAMReadOnly for the listings. */
export async function deleteApplicationCascade(opts: { auth: ScwAuth; organizationId: string; applicationId: string }): Promise<void> {
  const { auth } = opts;
  const apiKeys = await listApiKeys(auth, opts.organizationId, opts.applicationId);
  for (const key of apiKeys) await deleteApiKey(auth, key.access_key);
  const policies = await listOrganizationPolicies(auth, opts.organizationId);
  for (const policy of policies.filter((p) => p.application_id === opts.applicationId)) {
    await scwSend(auth, 'DELETE', `${iamBase}/policies/${policy.id}`);
  }
  await scwSend(auth, 'DELETE', `${iamBase}/applications/${opts.applicationId}`);
  console.info(`  ${tildeMark} Deleted IAM application ${opts.applicationId} (${apiKeys.length} key(s))`);
}

/** Delete the per-mode IAM group (after its members are gone). */
export async function deleteGroup(opts: { auth: ScwAuth; organizationId: string; slug: string; mode: string }): Promise<void> {
  const group = await findGroup(opts.auth, opts.organizationId, principalNames(opts.slug, opts.mode).group);
  if (group) await scwSend(opts.auth, 'DELETE', `${iamBase}/groups/${group.id}`);
}
