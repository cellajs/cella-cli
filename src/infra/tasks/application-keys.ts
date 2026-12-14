// review status:unreviewed

import type { ApplicationKey } from '../lib/scaleway/declared-identities';
import { createApiKey, deleteApiKey, listApiKeys, resolveApplicationIdByName } from '../lib/scaleway/iam-client';
import type { SecretManagerClient } from '../lib/scaleway/scaleway-secret-manager';
import type { ScwAuth } from '../lib/scaleway/scw-fetch';
import { runtimeFolder } from '../lib/scaleway/secret-paths';

/** The Secret Manager calls an application key needs. */
export type ApplicationKeySecrets = Pick<SecretManagerClient, 'getSecretByName' | 'ensureSecret' | 'deleteSecret' | 'putSecretValue'>;

/** What an application key needs: nothing, a new key, or the removal of keys beside the stored one. */
export interface ApplicationKeyStep {
  key: ApplicationKey;
  change: 'none' | 'make' | 'prune';
  /** Live keys of the application other than the stored one. */
  extra: string[];
}

/** The access-half container's description: it names the access key, which is no secret. The plan compares it with IAM from metadata alone. */
function storedKeyDescription(key: ApplicationKey, accessKey: string): string {
  return `${key.label}: ${accessKey}`;
}

/** The access key a container's description names; undefined for any other description. */
function storedAccessKey(description: string | null | undefined): string | undefined {
  return description?.match(/: (SCW[A-Z0-9]+)$/)?.[1];
}

/**
 * An application's key against what IAM holds, from metadata only: `make` when no key is stored in the runtime folder or the stored one is
 * no longer live, `prune` when the application holds keys beside it, `none` otherwise. Any key that reads IAM and secret metadata computes it.
 */
export async function planApplicationKey(opts: {
  auth: ScwAuth;
  secrets: Pick<ApplicationKeySecrets, 'getSecretByName'>;
  organizationId: string;
  key: ApplicationKey;
}): Promise<ApplicationKeyStep> {
  const { key } = opts;
  const container = await opts.secrets.getSecretByName(key.secretNames.accessKey, runtimeFolder);
  const stored = (container?.version_count ?? 0) > 0 ? storedAccessKey(container?.description) : undefined;
  const applicationId = await resolveApplicationIdByName(opts.auth, opts.organizationId, key.application);
  const live = applicationId ? (await listApiKeys(opts.auth, opts.organizationId, applicationId)).map((apiKey) => apiKey.access_key) : [];
  const extra = live.filter((accessKey) => accessKey !== stored);
  if (!stored || !live.includes(stored)) return { key, change: 'make', extra };
  return { key, change: extra.length > 0 ? 'prune' : 'none', extra };
}

/**
 * Carry out the step at an Owner moment. `make`: a new key for the application, its two halves written into the runtime folder, then
 * every other key of the application deleted. The machines that booted with the old one fail to sign until the deploy that follows.
 * `prune`: the keys beside the stored one deleted.
 */
export async function writeApplicationKey(opts: {
  auth: ScwAuth;
  secrets: ApplicationKeySecrets;
  organizationId: string;
  projectId: string;
  step: ApplicationKeyStep;
  log?: (message: string) => void;
}): Promise<void> {
  const log = opts.log ?? ((message) => console.info(message));
  const { step } = opts;
  const { application, label, secretNames } = step.key;
  if (step.change === 'none') return;
  const applicationId = await resolveApplicationIdByName(opts.auth, opts.organizationId, application);
  if (!applicationId) throw new Error(`${label}: IAM application '${application}' does not exist`);
  let keep: string | undefined;
  if (step.change === 'make') {
    const made = await createApiKey(opts.auth, { applicationId, description: label, defaultProjectId: opts.projectId });
    // The access half's container names the stored key: it is made anew and written last. Until then a rerun finds no key stored and
    // makes one, where an access half written first would name a key whose secret half failed to follow.
    const old = await opts.secrets.getSecretByName(secretNames.accessKey, runtimeFolder);
    if (old) await opts.secrets.deleteSecret(old.id);
    const halves = [
      { secretName: secretNames.secretKey, value: made.secret_key, description: `${label}, secret half` },
      { secretName: secretNames.accessKey, value: made.access_key, description: storedKeyDescription(step.key, made.access_key) },
    ];
    for (const { secretName, value, description } of halves) {
      const container =
        (await opts.secrets.getSecretByName(secretName, runtimeFolder)) ??
        (await opts.secrets.ensureSecret({ name: secretName, path: runtimeFolder, description }));
      await opts.secrets.putSecretValue({ secretId: container.id, value, description: 'Made at an Owner moment', disablePrevious: true });
    }
    keep = made.access_key;
    log(`  ✎ ${label} of ${application}: ${made.access_key}`);
  }
  for (const accessKey of (await listApiKeys(opts.auth, opts.organizationId, applicationId)).map((apiKey) => apiKey.access_key)) {
    if (accessKey === keep || (step.change === 'prune' && !step.extra.includes(accessKey))) continue;
    await deleteApiKey(opts.auth, accessKey);
    log(`  ~ deleted ${application} key ${accessKey}`);
  }
}
