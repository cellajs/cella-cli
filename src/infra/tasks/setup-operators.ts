// review status:unreviewed

import { sameRules } from '../lib/scaleway/declared-identities';
import { resolveDnsProjectIds } from '../lib/scaleway/dns-zone-project';
import { iamBase, type LiveRule } from '../lib/scaleway/iam-client';
import { dnsPermissionSets, operatorOrgPermissionSets, operatorProjectPermissionSets } from '../lib/scaleway/permissions';
import { type LivePolicy, type PolicyReach, policyReach, readPolicy } from '../lib/scaleway/policy-reach';
import { type AppPrincipalNames, appPrincipalNames, principalSuffixes } from '../lib/scaleway/principals';
import { addApplicationToGroup, ensureApplication, ensureGroup, type PolicyRule } from '../lib/scaleway/scaleway-iam';
import { type ScwAuth, scwFetch, scwSend } from '../lib/scaleway/scw-fetch';
import { changeMark, checkMark, warningMark } from '../lib/utils/cli-output';

export interface SetupOperatorsOptions {
  callerSecretKey: string;
  organizationId: string;
  /** The project of the environment the action runs for, among `projectIds`. */
  projectId: string;
  /** The app's own slug (`appSlug`): the operators are one set per app. */
  slug: string;
  /** The projects the operators reach from now on, beside every project their policy reaches today. */
  projectIds: readonly string[];
  /** The stack's DNS zone: a zone served from a project outside the app's adds a DNS-only rule for that project. */
  dnsZone?: string;
  log?: (message: string) => void;
}

/** What the operators' policy needed: made, its rules replaced in place, or nothing. */
export type PolicyChange = 'created' | 'updated' | 'unchanged';

/** The description the operators' policy carries, by which an old one is told from the declared one. */
export const operatorPolicyDescription = "Operator policy: all products of the app's projects + IAM read, no condition (auto-generated)";

/** Where an operator key made under the old address condition is revoked, for every notice that a rewrite dropped it. */
function durableKeyRevokeNotice(names: AppPrincipalNames): string {
  return `A key of '${names.operator}' made before this works from every address until it ends: revoke a durable one in the console (IAM → Applications → ${names.operator} → API keys).`;
}

/**
 * The operators' rules: every product of the app's projects, DNS in the serving zone's project when that is none of them, and IAM read in
 * the organization. No rule carries a condition: a key is held to its day, not to an address.
 */
export function operatorRules(opts: { projectIds: readonly string[]; organizationId: string; dnsProjectIds: readonly string[] }): PolicyRule[] {
  const zoneProjects = opts.dnsProjectIds.filter((id) => !opts.projectIds.includes(id));
  return [
    { permission_set_names: operatorProjectPermissionSets, project_ids: [...opts.projectIds] },
    ...(zoneProjects.length > 0 ? [{ permission_set_names: dnsPermissionSets, project_ids: zoneProjects }] : []),
    { permission_set_names: operatorOrgPermissionSets, organization_id: opts.organizationId },
  ];
}

/**
 * Write the operators group's policy: make it, or replace its rules and description in place so the keys it grants keep working. A policy
 * of that name bound to another principal is left alone and named: it is fixed in the console. Needs IAM write and read: an Owner key.
 */
async function writeOperatorsPolicy(
  auth: ScwAuth,
  organizationId: string,
  policy: { name: string; groupId: string; rules: PolicyRule[] },
  live: LivePolicy | undefined,
): Promise<{ change: PolicyChange; conditionDropped: boolean }> {
  if (!live) {
    await scwFetch(auth, 'POST', `${iamBase}/policies`, {
      name: policy.name,
      description: operatorPolicyDescription,
      organization_id: organizationId,
      group_id: policy.groupId,
      rules: policy.rules,
    });
    return { change: 'created', conditionDropped: false };
  }
  if (live.group_id !== policy.groupId)
    throw new Error(`'${policy.name}' grants to another principal than group ${policy.groupId}: fix it in the console.`);
  if (sameRules(live.rules, policy.rules) && live.description === operatorPolicyDescription) return { change: 'unchanged', conditionDropped: false };
  const conditionDropped = live.rules.some((rule) => Boolean(rule.condition));
  if (!sameRules(live.rules, policy.rules)) await scwSend(auth, 'PUT', `${iamBase}/rules`, { policy_id: live.id, rules: policy.rules });
  if (live.description !== operatorPolicyDescription) {
    await scwSend(auth, 'PATCH', `${iamBase}/policies/${live.id}`, { description: operatorPolicyDescription });
  }
  return { change: 'updated', conditionDropped };
}

/**
 * Set up the app's operators, at an Owner moment: the `<app>-operator` application as a member of the `<app>-operators` group, and one
 * policy, the group's, written in place when it exists, over `projectIds` and every project the operators reach today. No key is made: a
 * person makes a one-day key of the application, or of their own user as a member of the group, in the console at each sitting. Runs on
 * an Owner API key, as the operators hold no IAM write.
 */
export async function setupOperators(opts: SetupOperatorsOptions): Promise<void> {
  if (!opts.projectIds.includes(opts.projectId)) throw new Error(`setupOperators: project ${opts.projectId} is not among the app's projects.`);
  const log = opts.log ?? ((message) => console.info(message));
  const auth = { secretKey: opts.callerSecretKey };
  const names = appPrincipalNames(opts.slug);
  const policyName = `${names.operators}-policy`;

  const application = await ensureApplication(
    { ...opts, log },
    {
      suffix: principalSuffixes.operator,
      description: 'Operator principal: privileged infra changes in every environment of the app, on a key that ends within a day',
    },
  );
  const group = await ensureGroup({
    callerSecretKey: opts.callerSecretKey,
    organizationId: opts.organizationId,
    name: names.operators,
    description: 'The operators: people whose own one-day keys run privileged infra changes in every environment of the app (managed by cella-infra)',
    log,
  });
  if (!group) throw new Error(`the group '${names.operators}' could be neither found nor made`);

  // Read once: for the projects the operators reach today, and for the write below. A policy of that name that grants to another
  // principal adds no project.
  const live = await readPolicy(auth, opts.organizationId, policyName);
  const reached = live?.group_id === group.id ? operatorPolicyReach(live.rules).projectIds : [];
  const projectIds = [...new Set([...opts.projectIds, ...reached])];
  const dnsProjectIds = await resolveDnsProjectIds(auth, opts.dnsZone ?? '', opts.projectId);
  const rules = operatorRules({ projectIds, organizationId: opts.organizationId, dnsProjectIds });

  const written = await writeOperatorsPolicy(auth, opts.organizationId, { name: policyName, groupId: group.id, rules }, live);
  if (written.change === 'created') log(`  ${changeMark} Created IAM policy: ${policyName}`);
  else if (written.change === 'updated') log(`  ${changeMark} Replaced the rules of ${policyName} in place; its keys keep working`);
  else log(`  ${checkMark} ${policyName} grants what the code declares`);
  if (await addApplicationToGroup(opts.callerSecretKey, group, application.id)) log(`  ${changeMark} '${names.operator}' joined ${names.operators}`);
  if (written.conditionDropped) log(`  ${warningMark} ${durableKeyRevokeNotice(names)}`);
}

/** The projects the operators' policy gives every product in. */
export function operatorPolicyReach(rules: readonly LiveRule[]): PolicyReach {
  return policyReach(rules, operatorProjectPermissionSets);
}
