// review status:unreviewed

import type * as pulumi from '@pulumi/pulumi';
import * as scaleway from '@pulumiverse/scaleway';
import { appBucketName } from '../lib/app-buckets';
import { protectsStoredData, type RuntimeSecretDefinition, runtimeSecrets } from '../lib/runtime-secrets';
import { runtimeFolder } from '../lib/scaleway/secret-paths';
import { naming, region, tags } from '../pulumi-context';
import { databaseSecretValues } from './database';

/**
 * The value the program writes of a runtime secret, or undefined for one it writes no version of: the database's CA and each app bucket's
 * path. The operator task ensure-secrets makes the generated and derived values, and ensure-database the database connection strings,
 * straight into Secret Manager: they never pass through the state.
 */
function storeSuppliedData(definition: RuntimeSecretDefinition): pulumi.Input<string> | undefined {
  if (definition.valueSource !== 'engine') return undefined;
  const supplied = databaseSecretValues[definition.id];
  if (supplied !== undefined) return supplied;
  if (definition.bucket) return `s3://${appBucketName(naming.slug, definition.bucket.id)}/`;
  if (definition.generation === 'random' || definition.derivedFrom || definition.database) return undefined;
  throw new Error(`secrets: pulumi-owned secret '${definition.id}' has generation 'manual' but no derived value: add it to databaseSecretValues.`);
}

/**
 * A runtime secret's container, one per value, in the runtime folder, which only the deploy key reads: the deploy composes each machine's
 * env file from them. One whose value protects stored data outlives a destroy and a registry entry that disappears, as the final
 * dump of a teardown needs it, and an install adopts it again (lib/stack/kept-resources.ts).
 */
function secretContainer(definition: RuntimeSecretDefinition): void {
  const secret = new scaleway.secrets.Secret(
    `secret-${definition.secretName}`,
    { name: definition.secretName, path: runtimeFolder, description: definition.description, region, tags },
    { retainOnDelete: protectsStoredData(definition) },
  );
  const supplied = storeSuppliedData(definition);
  if (supplied !== undefined) {
    new scaleway.secrets.Version(`secret-version-${definition.secretName}`, { secretId: secret.id, data: supplied, region });
  }
}

// The containers of a bucket key's halves are `identities`' own, as the uploads key's are.
for (const definition of runtimeSecrets) if (!definition.bucket?.key) secretContainer(definition);
