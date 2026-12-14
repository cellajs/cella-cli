// review status:unreviewed

import * as pulumi from '@pulumi/pulumi';
import * as scaleway from '@pulumiverse/scaleway';
import { appBucketName, appBucketStatements, bucketAccessApplication } from '../lib/app-buckets';
import { appBuckets } from '../lib/description';
import { engineConfig as appConfig } from '../lib/description/app';
import { mode, naming, region, tagsAsMap } from '../pulumi-context';
import { bucketAccessApplicationId, operatorPrincipals } from './identities';

// A teardown keeps an app bucket with its policy, as it keeps the upload buckets, and an apply or install adopts one it finds live
// (lib/stack/kept-resources.ts).
const kept = { retainOnDelete: true };

for (const [id, bucket] of Object.entries(appBuckets)) {
  const name = appBucketName(naming.slug, id);
  const created = new scaleway.object.Bucket(
    `bucket-${id}`,
    {
      name,
      region,
      tags: tagsAsMap,
      // An adopted bucket keeps the versioning it has unless the description sets it.
      ...(bucket.versioned && {
        versioning: { enabled: true },
        lifecycleRules: [
          {
            id: 'cleanup-old-versions',
            enabled: true,
            noncurrentVersionExpiration: { noncurrentDays: appConfig.retention.backupDays },
            expiration: { expiredObjectDeleteMarker: true },
          },
        ],
      }),
    },
    kept,
  );
  const accesses = Object.entries(bucket.access).map(([access, { rights }]) =>
    bucketAccessApplicationId(bucketAccessApplication(naming.slug, mode, id, access)).apply((applicationId) => ({ access, rights, applicationId })),
  );
  new scaleway.object.BucketPolicy(
    `bucket-${id}-policy`,
    {
      bucket: created.name,
      region,
      policy: pulumi.jsonStringify({
        Version: '2023-04-17',
        Statement: pulumi
          .all([operatorPrincipals, pulumi.all(accesses)])
          .apply(([operators, resolved]) => appBucketStatements(name, operators, resolved)),
      }),
    },
    kept,
  );
}
