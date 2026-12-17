// review:unreviewed

import { menuPath } from '../lib/operator-actions';
import { type DeclaredPolicy, declaredApplications, keyedApplications } from '../lib/scaleway/declared-applications';
import { listOrganizationPolicies, resolveApplicationIdByName } from '../lib/scaleway/iam-client';
import { principalNames } from '../lib/scaleway/principals';
import type { ScwAuth } from '../lib/scaleway/scw-fetch';
import { type ApplicationKeySecrets, type ApplicationKeyStep, planApplicationKey } from './application-keys';
import { type DeclaredPolicyStep, planDeclaredPolicies } from './declared-policies';

/** A policy on one of the environment's IAM applications beside the declared one, which no step of the engine writes. */
interface ExtraPolicy {
  id: string;
  name: string;
  application: string;
}

/** Where an environment's IAM applications differ from what its code declares; every list empty when they are as declared. */
export interface ApplicationChanges {
  missingApplications: string[];
  /** The deploy application's name: `rotate-keys` makes it with its key, `identities` does not. */
  deployApplication: string;
  policies: DeclaredPolicyStep[];
  /** The step of each key the engine keeps: the uploads key, then each bucket access's. */
  keys: ApplicationKeyStep[];
  extraPolicies: ExtraPolicy[];
}

/** The policies on the declared applications beside the declared ones: each widens what its application may do, so `identities` deletes it. */
async function extraPolicies(auth: ScwAuth, organizationId: string, declared: readonly DeclaredPolicy[]): Promise<ExtraPolicy[]> {
  const ids = new Map<string, string>();
  for (const policy of declared) {
    const id = await resolveApplicationIdByName(auth, organizationId, policy.applicationName);
    if (id) ids.set(id, policy.applicationName);
  }
  const names = new Set(declared.map((policy) => policy.name));
  return (await listOrganizationPolicies(auth, organizationId)).flatMap((policy) => {
    const application = policy.application_id ? ids.get(policy.application_id) : undefined;
    return application && !names.has(policy.name) ? [{ id: policy.id, name: policy.name, application }] : [];
  });
}

/**
 * The application plan: where the deploy key's and the keyed applications differ from what the environment's code declares, in their
 * applications, policies and keys. Read with any key that reads IAM and secret metadata; nothing is written. The apply reads it at its start, and `identities` writes what it names.
 */
export async function planApplicationChanges(opts: {
  auth: ScwAuth;
  organizationId: string;
  projectId: string;
  slug: string;
  mode: string;
  secrets: Pick<ApplicationKeySecrets, 'getSecretByName'>;
}): Promise<ApplicationChanges> {
  const { auth, organizationId, slug, mode } = opts;
  const declared = declaredApplications({ slug, mode }, { projectId: opts.projectId, organizationId });
  const missingApplications: string[] = [];
  for (const name of declared.applications) if (!(await resolveApplicationIdByName(auth, organizationId, name))) missingApplications.push(name);
  const keys: ApplicationKeyStep[] = [];
  for (const { key } of keyedApplications({ slug, mode, projectId: opts.projectId })) {
    keys.push(await planApplicationKey({ auth, secrets: opts.secrets, organizationId, key }));
  }
  return {
    missingApplications,
    deployApplication: principalNames(slug, mode).ciDeploy,
    policies: await planDeclaredPolicies(auth, organizationId, declared.policies),
    keys,
    extraPolicies: await extraPolicies(auth, organizationId, declared.policies),
  };
}

/** The changes as lines to print. */
export function applicationChangeLines(changes: ApplicationChanges): string[] {
  const words: Record<DeclaredPolicyStep['change'], string> = {
    none: 'as declared',
    create: 'to create',
    update: 'rules to replace',
    'missing-application': 'to create once its application exists',
  };
  return [
    ...changes.missingApplications.map((name) =>
      name === changes.deployApplication ? `application ${name}: to create with "${menuPath('rotate-keys')}"` : `application ${name}: to create`,
    ),
    ...changes.policies.filter((step) => step.change !== 'none').map((step) => `policy ${step.policy}: ${words[step.change]}`),
    ...changes.keys.flatMap(({ key, change, extra }) => {
      const named = `${key.label.toLowerCase()} of ${key.application}`;
      if (change === 'make') return [`${named}: to make${extra.length > 0 ? `, its ${extra.length} other key(s) deleted` : ''}`];
      return change === 'prune' ? [`${named}: ${extra.length} key(s) beside it to delete`] : [];
    }),
    ...changes.extraPolicies.map((policy) => `policy ${policy.name} on ${policy.application}: beside the declared one, to delete`),
  ];
}
