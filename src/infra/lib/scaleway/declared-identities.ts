// review status:unreviewed

import { bucketAccessApplication, bucketAccessSets, bucketAccessSuffix, bucketKeySecretNames } from '../app-buckets';
import { appBuckets } from '../description';
import type { EngineConfig } from '../description/schema';
import { uploadsKeySecrets } from '../runtime-secrets-config';
import { appStorageNeeds, services } from '../services';
import { deployPolicy } from './deploy-policy';
import type { LiveRule } from './iam-client';
import { uploadsPermissionSets } from './permissions';
import { principalNames, principalSuffixes, principalTags } from './principals';
import type { PolicyRule } from './scaleway-iam';

/** One policy as it must be: the identity it belongs to, and its rules. */
export interface DeclaredPolicy {
  name: string;
  /** The IAM application the policy grants to. */
  applicationName: string;
  description: string;
  rules: PolicyRule[];
  tags: string[];
}

/** What an Owner moment writes for one environment: the applications, and the policy of each. */
export interface DeclaredIdentities {
  applications: string[];
  policies: DeclaredPolicy[];
}

/** A key the engine keeps for an application of the environment's, its halves in two containers of the runtime folder. */
export interface ApplicationKey {
  application: string;
  /** What the logs and the access half's container description call it. */
  label: string;
  secretNames: { accessKey: string; secretKey: string };
}

/**
 * An application of the environment's whose key the engine makes and keeps: the uploads application, and one per access of an app bucket.
 * Each has object rights in the project, which only its buckets' policies admit.
 */
export interface KeyedApplication {
  /** The name after `<slug>-<mode>-`. */
  suffix: string;
  description: string;
  policy: DeclaredPolicy;
  key: ApplicationKey;
}

/** The keyed applications the registry and the description declare: the uploads one with upload buckets, then each bucket access's. */
export function keyedApplications(opts: { slug: string; mode: string; projectId: string }): KeyedApplication[] {
  const { slug, mode, projectId } = opts;
  const keyed = (
    application: string,
    fields: { suffix: string; description: string; label: string; secretNames: ApplicationKey['secretNames'] },
    policy: { description: string; sets: readonly string[] },
  ): KeyedApplication => ({
    suffix: fields.suffix,
    description: fields.description,
    policy: {
      name: `${application}-policy`,
      applicationName: application,
      description: policy.description,
      rules: [{ permission_set_names: [...policy.sets], project_ids: [projectId] }],
      tags: principalTags(slug, mode),
    },
    key: { application, label: fields.label, secretNames: fields.secretNames },
  });
  const [accessHalf, secretHalf] = uploadsKeySecrets;
  const uploads = declaresUploads()
    ? [
        keyed(
          principalNames(slug, mode).uploads,
          {
            suffix: principalSuffixes.uploads,
            description: "The uploads key: signs the backend's uploads and presigned URLs",
            label: 'Uploads key',
            secretNames: { accessKey: accessHalf.secretName, secretKey: secretHalf.secretName },
          },
          {
            description: "Object access on the upload buckets, for the backend's uploads and presigned URLs (written at Owner moments)",
            sets: uploadsPermissionSets,
          },
        ),
      ]
    : [];
  const buckets = Object.entries(appBuckets).flatMap(([id, bucket]) =>
    Object.entries(bucket.access).map(([access, { rights }]) =>
      keyed(
        bucketAccessApplication(slug, mode, id, access),
        {
          suffix: bucketAccessSuffix(id, access),
          description: `The ${access} key of the ${id} bucket: ${rights.join(', ')}`,
          label: `Bucket key ${id}/${access}`,
          secretNames: bucketKeySecretNames(id, access),
        },
        {
          description: `Object rights the ${id} bucket's policy limits to that bucket (written at Owner moments)`,
          sets: bucketAccessSets(rights),
        },
      ),
    ),
  );
  return [...uploads, ...buckets];
}

/**
 * Whether the registry declares an uploads application: a service signs uploads, so the upload buckets exist. Registry-derived, as the
 * buckets are, so `enabled` and `singleVM` never touch IAM.
 */
export function declaresUploads(): boolean {
  return appStorageNeeds(services).uploadBuckets;
}

/** Every identity an environment's code declares: the deploy key and the keyed applications, with their policies. */
export function declaredIdentities(
  appConfig: Pick<EngineConfig, 'slug' | 'mode'>,
  ids: { projectId: string; organizationId: string },
): DeclaredIdentities {
  const { slug, mode } = appConfig;
  const keyed = keyedApplications({ slug, mode, projectId: ids.projectId });
  return {
    applications: [principalNames(slug, mode).ciDeploy, ...keyed.map(({ key }) => key.application)],
    policies: [deployPolicy({ slug, mode, ...ids }), ...keyed.map(({ policy }) => policy)],
  };
}

/** A rule in a form two rules compare by: sets and projects in order, an absent condition as empty. */
function ruleKey(rule: LiveRule): string {
  return JSON.stringify([
    [...(rule.permission_set_names ?? [])].sort(),
    [...(rule.project_ids ?? [])].sort(),
    rule.organization_id ?? '',
    rule.condition ?? '',
  ]);
}

/** True when the live rules grant exactly what the wanted ones do, in any order. */
export function sameRules(live: readonly LiveRule[], wanted: readonly PolicyRule[]): boolean {
  const a = live.map(ruleKey).sort();
  const b = wanted.map(ruleKey).sort();
  return a.length === b.length && a.every((key, index) => key === b[index]);
}
