// review status:unreviewed

import type { EngineConfig } from '../../lib/description/schema';
import type { KeyPair } from '../../lib/scaleway/operator-identity';
import { makeS3Client } from '../../lib/scaleway/s3-client';
import { createSecretManagerClient } from '../../lib/scaleway/scaleway-secret-manager';
import { runtimeFolder } from '../../lib/scaleway/secret-paths';
import { importPlan, type KeptResource } from '../../lib/stack/kept-resources';
import { checkMark, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { infraDir } from '../../lib/utils/paths';

/**
 * Import each of `kept` that is live in the environment's project and absent from the state (lib/stack/kept-resources.ts), before the `up`
 * that would otherwise make it again: what a teardown kept, and an app bucket made by hand under its declared name. Run under the stack
 * lease. Nothing for an empty `kept` or a stack that holds it all. A listing that fails is left to the `up`, which then names what exists.
 */
export async function adoptKept(opts: {
  appConfig: Pick<EngineConfig, 's3'>;
  projectId: string;
  /** The operator key's secret, which lists the runtime folder. */
  secretKey: string;
  /** The state side's key, which lists the project's buckets. */
  stateKey: KeyPair;
  stackName: string;
  /** Child-process env carrying the provider key. */
  childEnv: Record<string, string>;
  kept: readonly KeptResource[];
}): Promise<void> {
  if (opts.kept.length === 0) return;
  const region = opts.appConfig.s3.region;
  const live = await Promise.all([
    makeS3Client(region, opts.stateKey.accessKey, opts.stateKey.secretKey).then(async (s3) => {
      const { ListBucketsCommand } = await import('@aws-sdk/client-s3');
      return ((await s3.send(new ListBucketsCommand({}))).Buckets ?? []).flatMap((bucket) => (bucket.Name ? [bucket.Name] : []));
    }),
    createSecretManagerClient({ secretKey: opts.secretKey, region, projectId: opts.projectId }).listSecrets(runtimeFolder),
  ]).catch((error) => {
    console.warn(`  ${warningMark} Could not list what a teardown may have kept (${errorMessage(error)}).`);
    return undefined;
  });
  if (!live) return;
  // @pulumi/pulumi declares no exports, and Node refuses to import a folder
  const { LocalWorkspace } = await import('@pulumi/pulumi/automation/index.js');
  const stack = await LocalWorkspace.createOrSelectStack({ stackName: opts.stackName, workDir: infraDir }, { envVars: opts.childEnv });
  const plan = importPlan(opts.kept, { buckets: live[0], secrets: live[1] }, await stack.exportStack(), region);
  if (plan.length === 0) return;
  console.info(`\n→ Adopting what lives outside the state: ${plan.map((resource) => resource.name).join(', ')}`);
  await stack.import({ resources: plan, protect: false, generateCode: false, onOutput: (line) => process.stdout.write(line) });
  console.info(`  ${checkMark} Adopted: the \`up\` updates them in place.`);
}
