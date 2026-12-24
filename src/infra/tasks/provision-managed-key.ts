// review:unreviewed

import type { ManagedKeyHalf } from '../lib/description/schema';
import type { ManagedKeyDefinition } from '../lib/managed-keys';
import { actionCommand } from '../lib/operator-actions';
import { type RuntimeSecretDefinition, runtimeSecrets } from '../lib/runtime-secrets';
import { provisionScopedKey } from '../lib/scaleway/scaleway-iam';
import { createSecretManagerClient, type SecretManagerSecret } from '../lib/scaleway/scaleway-secret-manager';
import type { ScwAuth } from '../lib/scaleway/scw-fetch';
import { runtimeFolder } from '../lib/scaleway/secret-paths';
import { checkMark } from '../lib/utils/cli-output';

interface ProvisionManagedKeyOptions {
  /** The managed key to create (from `managedKeys`). */
  definition: ManagedKeyDefinition;
  /** IAM-capable caller key: needs IAMManager to create the app/policy + key. */
  auth: ScwAuth;
  organizationId: string;
  projectId: string;
  region: string;
  slug: string;
  /** Deploy mode: per-mode app naming and grouping. */
  mode: string;
}

interface ProvisionManagedKeyResult {
  /** The `<slug>-<mode>-<suffix>` IAM application the key belongs to. */
  applicationId: string;
  /** secretName → written revision, one per assigned half. */
  seeded: Record<string, number>;
}

function runtimeSecretById(id: string): RuntimeSecretDefinition {
  const secret = runtimeSecrets.find((entry) => entry.id === id);
  // managed-keys.ts validates every assign target at load time, so this is a
  // config-drift guard, not an expected runtime path.
  if (!secret) throw new Error(`provision-managed-key: unknown runtime secret id '${id}' (managedKeys of cella/infra/description.yml drift).`);
  return secret;
}

/**
 * Creates or rotates a scoped IAM key into Pulumi-owned runtime-secret containers.
 * Every target is verified before key creation, avoiding orphan keys and out-of-band
 * containers. New versions disable prior values; the named IAM application is reused.
 */
export async function provisionManagedKey(opts: ProvisionManagedKeyOptions): Promise<ProvisionManagedKeyResult> {
  const { definition } = opts;
  const client = createSecretManagerClient(opts.auth, { region: opts.region, projectId: opts.projectId });

  const targets = (Object.entries(definition.assign) as [ManagedKeyHalf, string][]).map(([field, secretId]) => ({
    field,
    secret: runtimeSecretById(secretId),
  }));

  // Resolve + verify every target container up front. Creating an IAM key is a
  // side effect we cannot cheaply undo, so bail before creating it if a container is
  // missing so a live key is never leaked.
  const containersBySecretName = new Map<string, SecretManagerSecret>();
  for (const { secret } of targets) {
    const container = await client.getSecretByName(secret.secretName, runtimeFolder);
    if (!container) {
      throw new Error(
        `${secret.secretName} (${secret.envVar}) has no container yet: \`${actionCommand('apply')}\` creates it, then provision the ${definition.label} key.`,
      );
    }
    containersBySecretName.set(secret.secretName, container);
  }

  const created = await provisionScopedKey(
    { auth: opts.auth, organizationId: opts.organizationId, projectId: opts.projectId, slug: opts.slug, mode: opts.mode },
    {
      suffix: definition.suffix,
      appDescription: definition.appDescription,
      policyDescription: definition.policyDescription,
      buildRules: ({ projectId }) => [{ permission_set_names: [...definition.permissionSets], project_ids: [projectId] }],
    },
  );

  const seeded: Record<string, number> = {};
  for (const { field, secret } of targets) {
    const value = field === 'accessKey' ? created.accessKey : created.secretKey;
    const container = containersBySecretName.get(secret.secretName);
    if (!container) continue;
    const { revision } = await client.putSecretValue({
      secretId: container.id,
      value,
      description: `Created by infra CLI (${definition.suffix})`,
      disablePrevious: true,
    });
    seeded[secret.secretName] = revision;
    console.info(`  ${checkMark} Wrote ${secret.secretName} (${secret.envVar}) → revision ${revision}`);
  }

  return { applicationId: created.applicationId, seeded };
}
