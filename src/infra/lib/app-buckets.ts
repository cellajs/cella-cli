// review status:unreviewed

import type { RuntimeSecretDefinition } from './runtime-secrets';
import { secretIdOf, storedNameOf } from './runtime-secrets-config';

/** What an access may do with its bucket's objects. `read` lists them too. */
export const bucketRights = ['read', 'write', 'delete'] as const;
export type BucketRight = (typeof bucketRights)[number];

/** One access of an app bucket: an application of its own, whose key's halves fill two variables of the services named. */
export interface BucketAccessConfig {
  rights: readonly BucketRight[];
  services: readonly string[];
  variables: { accessKey: string; secretKey: string };
}

/** An app bucket as `buckets` of the description declares it, keyed by its id. */
export interface AppBucketConfig {
  versioned: boolean;
  /** The runtime secret that holds the bucket as an `s3://` path. Absent when no service reads it. */
  path?: { variable: string; services: readonly string[] };
  access: Readonly<Record<string, BucketAccessConfig>>;
}

/**
 * The project-wide permission set of each right. A set reaches every bucket of the project that has no policy of its own: the bucket
 * policy is what limits an access's key to its bucket.
 */
const rightSets: Record<BucketRight, string> = {
  read: 'ObjectStorageObjectsRead',
  write: 'ObjectStorageObjectsWrite',
  delete: 'ObjectStorageObjectsDelete',
};

/** The bucket policy's actions of each right, which IAM's set of that right also allows; aborting a multipart upload is a delete. */
const rightActions: Record<BucketRight, readonly string[]> = {
  read: ['s3:ListBucket', 's3:GetObject'],
  write: ['s3:PutObject', 's3:ListBucketMultipartUploads', 's3:ListMultipartUploadParts'],
  delete: ['s3:DeleteObject', 's3:AbortMultipartUpload'],
};

/** A bucket policy holds at most ten statements: the operators' one, and one per access. */
export const maxBucketAccesses = 9;

/** The bucket's name: the environment's slug, then its id. */
export const appBucketName = (slug: string, id: string): string => `${slug}-${id}`;

/** The name of an access's application after `<slug>-<mode>-`. */
export const bucketAccessSuffix = (id: string, access: string): string => `bucket-${id}-${access}`;

/** An access's application in one environment, `<slug>-<mode>-bucket-<id>-<access>`. */
export const bucketAccessApplication = (slug: string, mode: string, id: string, access: string): string =>
  `${slug}-${mode}-${bucketAccessSuffix(id, access)}`;

/** The runtime-folder containers of an access's key halves, which `identities` writes. */
export const bucketKeySecretNames = (id: string, access: string): { accessKey: string; secretKey: string } => ({
  accessKey: `${bucketAccessSuffix(id, access)}-access-key`,
  secretKey: `${bucketAccessSuffix(id, access)}-secret-key`,
});

/** The IAM permission sets an access's application takes in the project, in the order of `bucketRights`. */
export function bucketAccessSets(rights: readonly BucketRight[]): string[] {
  return bucketRights.filter((right) => rights.includes(right)).map((right) => rightSets[right]);
}

/** One statement of a bucket policy, as Scaleway reads it. */
export interface BucketPolicyStatement {
  Sid: string;
  Effect: 'Allow';
  Principal: { SCW: string | string[] };
  Action: string[];
  Resource: string[];
}

/**
 * The policy of an app bucket: the operators' statement, then one per access that names its application alone, this bucket and its objects,
 * and the actions of its rights. No statement admits the public. Deny-by-default: a key the policy names nowhere reads nothing here.
 * @param operators the principals of the people who apply; empty drops their statement
 * @param accesses each access with the id of its application
 */
export function appBucketStatements(
  bucketName: string,
  operators: readonly string[],
  accesses: readonly { access: string; applicationId: string; rights: readonly BucketRight[] }[],
): BucketPolicyStatement[] {
  const resources = [bucketName, `${bucketName}/*`];
  return [
    ...(operators.length > 0
      ? [{ Sid: 'OperatorAccess', Effect: 'Allow' as const, Principal: { SCW: [...operators] }, Action: ['s3:*'], Resource: resources }]
      : []),
    ...accesses.map(({ access, applicationId, rights }) => ({
      // A Sid takes letters and digits alone
      Sid: `Access${access.replace(/(?:^|-)([a-z0-9])/g, (_match, char: string) => char.toUpperCase())}`,
      Effect: 'Allow' as const,
      Principal: { SCW: `application_id:${applicationId}` },
      Action: bucketRights.filter((right) => rights.includes(right)).flatMap((right) => rightActions[right]),
      Resource: resources,
    })),
  ];
}

/**
 * The runtime secrets of the app's buckets, in declaration order: each bucket's path, which the program writes, then each access's key
 * halves, which `identities` writes into containers of the runtime folder that no Pulumi resource holds.
 */
export function bucketRuntimeSecrets(buckets: Readonly<Record<string, AppBucketConfig>>): RuntimeSecretDefinition[] {
  return Object.entries(buckets).flatMap(([id, bucket]) => [
    ...(bucket.path
      ? [
          {
            id: secretIdOf(bucket.path.variable),
            secretName: storedNameOf(bucket.path.variable),
            description: `The ${id} bucket as an s3:// path (written by the apply)`,
            envVar: bucket.path.variable,
            required: true,
            valueSource: 'engine' as const,
            generation: 'manual' as const,
            secret: true,
            services: bucket.path.services,
            bucket: { id },
          },
        ]
      : []),
    ...Object.entries(bucket.access).flatMap(([access, { services, variables }]) =>
      (['accessKey', 'secretKey'] as const).map((half) => ({
        id: secretIdOf(variables[half]),
        secretName: bucketKeySecretNames(id, access)[half],
        description: `${half === 'accessKey' ? 'Access key' : 'Secret key'} of the ${id} bucket's ${access} access (written by identities)`,
        envVar: variables[half],
        required: true,
        valueSource: 'engine' as const,
        generation: 'manual' as const,
        secret: true,
        services,
        bucket: { id, key: { access, half } },
      })),
    ),
  ]);
}
