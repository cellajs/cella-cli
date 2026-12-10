import { spawnSync } from 'node:child_process';
import { storeDeployKeyCopy } from '../../lib/deploy/main-job';
import { deriveInfra } from '../../lib/naming';
import { actionCommand } from '../../lib/operator-actions';
import { ensureDnsZone } from '../../lib/scaleway/ensure-dns-zone';
import type { KeyPair } from '../../lib/scaleway/operator-identity';
import { buildProviderEnv } from '../../lib/scaleway/provider-env';
import { makeS3Client, stateKeyOf } from '../../lib/scaleway/s3-client';
import { createSecretManagerClient } from '../../lib/scaleway/scaleway-secret-manager';
import { runtimeFolder } from '../../lib/scaleway/secret-paths';
import { inFirstProvisioning } from '../../lib/stack/bootstrap-stack-state';
import { controlActor, lockKey, makeControlClient, readObjectModified, recordRotation } from '../../lib/stack/control-store';
import { importPlan, keptResources } from '../../lib/stack/kept-resources';
import { writeStackFileProjectId } from '../../lib/stack/project-per-mode';
import { runPulumiUpWithHint } from '../../lib/stack/pulumi-up';
import { checkMark, crossMark, pc, warningMark } from '../../lib/utils/cli-output';
import { engineTaskCommand } from '../../lib/utils/engine-task';
import { errorMessage } from '../../lib/utils/errors';
import { infraDir, repoRoot } from '../../lib/utils/paths';
import { ensureDatabaseForStack } from '../../tasks/ensure-database';
import { ensureSecrets } from '../../tasks/ensure-secrets';
import { type PublishedEngine, pruneEngines, publishEngine, recordAppliedEngine } from '../../tasks/publish-engine';
import { seedOperatorSecrets } from '../../tasks/seed-operator-secrets';
import { confirm, input } from '../prompts/back';
import { maskedSecret } from '../prompts/masked-secret';
import type { InfraContext } from '../shared';
import {
  acquireStackLockOrEnd,
  autoAcceptDefaults,
  confirmOrDefault,
  endAction,
  endActionWithHint,
  endsAction,
  pointTo,
  pulumiLoginUrl,
  stackNameFor,
} from '../shared';
import { endOnOpenDbEndpoint } from './apply';
import { printLaunchChecklist } from './install-checklist';
import { connectRepository, offerFirstDeploy } from './install-connect';
import type { OwnerMomentResult } from './install-owner-moment';
import { endOnShutOutOfBuckets } from './operator-apply';
import type { OperatorKey } from './operator-unlock';
import { awaitsFirstDeploy } from './start-deploy';

/** An optional masked value: empty when the prompt cannot run (no terminal), while a Ctrl-C at it still leaves the wizard. */
async function optionalSecret(message: string): Promise<string> {
  try {
    return await maskedSecret({ message });
  } catch (error) {
    if (endsAction(error)) throw error;
    return '';
  }
}

/**
 * Run a labelled command in `cwd`, the infra folder by default, and end the action on a non-zero exit; with `retry`, a failure first asks to
 * run it again.
 */
async function mustRun(
  label: string,
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  opts: { retry?: boolean; cwd?: string } = {},
): Promise<void> {
  while (true) {
    console.info(`\n→ ${label}\n  $ ${cmd} ${args.join(' ')}`);
    const { status } = spawnSync(cmd, args, { cwd: opts.cwd ?? infraDir, env, stdio: 'inherit' });
    if (status === 0) return;
    console.error(`\n${crossMark} ${label} failed (exit ${status}).`);
    if (!opts.retry || !(await confirm({ message: 'Retry?', default: true }))) endAction(status ?? 1);
  }
}

/** What the operator part of an install shares. */
interface InstallContext {
  context: InfraContext;
  appConfig: InfraContext['appConfig'];
  projectId: string;
  /** The operator key's secret: provider auth, Secret Manager writes and IAM reads. */
  secretKey: string;
  /** The key for the state side (backend login, lease): the operator key, naming this project. */
  stateKey: KeyPair;
  stackName: string;
  /** Child-process env carrying the provider key. */
  childEnv: Record<string, string>;
}

/** Operator secret values gathered at the first-install prompts, seeded once the first `pulumi up` made their containers. */
interface OperatorSecretValues {
  adminEmail: string;
  brevoApiKey: string;
}

/** The admin email, required at a first install so the first deploy cannot end blocked on it; `--defaults` takes INFRA_ADMIN_EMAIL. */
async function askAdminEmail(): Promise<string> {
  const message = 'Admin email (the first account, signs in with a magic link)';
  const fromEnv = process.env.INFRA_ADMIN_EMAIL?.trim();
  if (autoAcceptDefaults()) {
    if (!fromEnv?.includes('@')) {
      console.error(`${crossMark} Under --defaults the admin email comes from INFRA_ADMIN_EMAIL, which holds no email address: set it there.`);
      return endAction(1);
    }
    console.info(pc.dim(`  [defaults] ${message} -> ${fromEnv}`));
    return fromEnv;
  }
  const email = await input({ message, default: fromEnv, validate: (value) => value.includes('@') || 'An email address, with an @.' });
  return email.trim();
}

/**
 * Import what a teardown kept and the state lacks (lib/stack/kept-resources.ts), before the `up` that would otherwise make it again. Nothing
 * on a stack that holds it all. A listing that fails is left to the `up`, which then names what exists.
 */
async function adoptKept(ctx: InstallContext): Promise<void> {
  const region = ctx.appConfig.s3.region;
  const live = await Promise.all([
    makeS3Client(region, ctx.stateKey.accessKey, ctx.stateKey.secretKey).then(async (s3) => {
      const { ListBucketsCommand } = await import('@aws-sdk/client-s3');
      return ((await s3.send(new ListBucketsCommand({}))).Buckets ?? []).flatMap((bucket) => (bucket.Name ? [bucket.Name] : []));
    }),
    createSecretManagerClient({ secretKey: ctx.secretKey, region, projectId: ctx.projectId }).listSecrets(runtimeFolder),
  ]).catch((error) => {
    console.warn(`  ${warningMark} Could not list what a teardown may have kept (${errorMessage(error)}).`);
    return undefined;
  });
  if (!live) return;
  // @pulumi/pulumi declares no exports, and Node refuses to import a folder
  const { LocalWorkspace } = await import('@pulumi/pulumi/automation/index.js');
  const stack = await LocalWorkspace.createOrSelectStack({ stackName: ctx.stackName, workDir: infraDir }, { envVars: ctx.childEnv });
  const plan = importPlan(keptResources(ctx.appConfig), { buckets: live[0], secrets: live[1] }, await stack.exportStack(), region);
  if (plan.length === 0) return;
  console.info(`\n→ Adopting what a teardown kept: ${plan.map((resource) => resource.name).join(', ')}`);
  await stack.import({ resources: plan, protect: false, generateCode: false, onOutput: (line) => process.stdout.write(line) });
  console.info(`  ${checkMark} Adopted: the \`up\` updates them in place.`);
}

/**
 * Make the boot-diag bucket, bare, when it is missing. The stack lease lives in it, and a first install takes the lease before the `up`
 * that configures the bucket: `adoptKept` hands the bare bucket to that `up`.
 */
async function ensureLeaseBucket(ctx: InstallContext): Promise<void> {
  const { ensureBucket } = await import('../../tasks/ensure-state-bucket');
  const bucket = deriveInfra(ctx.appConfig).naming.bootDiagBucket;
  const s3 = await makeS3Client(ctx.appConfig.s3.region, ctx.stateKey.accessKey, ctx.stateKey.secretKey);
  if ((await ensureBucket(s3, bucket)) === 'created') console.info(`  ${checkMark} Made the bucket ${bucket}, which holds the stack lease.`);
}

/** The engine image of this checkout, published on the operator key; undefined while the registry does not exist or when the build failed. */
async function publishEngineOrWarn(ctx: InstallContext): Promise<PublishedEngine | undefined> {
  return publishEngine({ appConfig: ctx.appConfig, projectId: ctx.projectId, secretKey: ctx.secretKey }).catch((error) => {
    console.warn(`${warningMark} The engine image could not be published (${errorMessage(error)}): ${pointTo('apply')} publishes it.`);
    return undefined;
  });
}

/**
 * Validate DNS, lock the stack, defer fresh compute, and converge Pulumi, on the operator key.
 * Once secret containers exist, seed the operator's values.
 */
async function provisionBaseInfra(ctx: InstallContext, operatorSecrets: OperatorSecretValues): Promise<void> {
  const { dnsZone, hasDomain } = deriveInfra(ctx.appConfig);
  if (hasDomain) {
    try {
      await ensureDnsZone({ secretKey: ctx.secretKey, projectId: ctx.projectId, domain: dnsZone });
    } catch (error) {
      if (endsAction(error)) throw error;
      console.error(`\n${warningMark} DNS zone check failed: ${errorMessage(error)}`);
      if (!(await confirmOrDefault({ message: 'Continue with pulumi up anyway?', default: false }))) endAction(1);
    }
  }
  if (ctx.context.state !== 'fresh') await endOnOpenDbEndpoint(ctx.context, ctx.secretKey);

  await ensureLeaseBucket(ctx);
  // Lock provisioning against concurrent operators and deploys; every exit path releases it, and abandoned locks expire or clear with `unlock`.
  const stackLock = await acquireStackLockOrEnd({
    appConfig: ctx.appConfig,
    accessKey: ctx.stateKey.accessKey,
    secretKey: ctx.stateKey.secretKey,
    stack: ctx.stackName,
    operation: 'install',
  });

  const firstProvision = ctx.context.state === 'fresh';
  // Until the first provisioning completes, the stack keeps compute deferred; a resume after a failed one is still that first provisioning.
  const firstProvisioning = inFirstProvisioning(ctx.context);
  try {
    await adoptKept(ctx);
  } catch (error) {
    await stackLock.release();
    if (endsAction(error)) throw error;
    endActionWithHint(
      `Could not adopt what a teardown kept: ${errorMessage(error)}`,
      { command: actionCommand('resume'), description: 'fix the cause above, then run it again to continue' },
      1,
    );
  }
  if (firstProvision) {
    // Fresh provision: the marker says the first provisioning has not finished, until its `up` succeeds (lib/stack/bootstrap-stack-state.ts).
    const startedAt = new Date().toISOString();
    spawnSync('pulumi', ['config', 'set', 'bootstrap:computeDeferred', startedAt, '--stack', ctx.stackName], {
      cwd: infraDir,
      env: ctx.childEnv,
      stdio: 'inherit',
    });
  }

  // The engine the main job runs: built and pushed before the `up` once the registry exists, as on a resume, and after the first one else.
  let engine = await publishEngineOrWarn(ctx);
  if (engine) ctx.childEnv.INFRA_ENGINE_IMAGE = engine.image;

  // The Scaleway provider authenticates from SCW_* env (childEnv), which carries the operator key.
  while (true) {
    const { code } = await runPulumiUpWithHint(ctx.stackName, ctx.childEnv);
    if (code === 0) break;
    if (!(await confirm({ message: 'Retry?', default: false }))) {
      await stackLock.release();
      endActionWithHint(
        `Base provisioning failed (pulumi up exited ${code})`,
        { command: actionCommand('resume'), description: 'fix the cause above, then run it again to continue' },
        code ?? 1,
      );
    }
  }
  if (firstProvisioning) {
    spawnSync('pulumi', ['config', 'rm', 'bootstrap:computeDeferred', '--stack', ctx.stackName], {
      cwd: infraDir,
      env: ctx.childEnv,
      stdio: 'ignore',
    });
  }
  if (!engine) {
    engine = await publishEngineOrWarn(ctx);
    if (engine) {
      ctx.childEnv.INFRA_ENGINE_IMAGE = engine.image;
      const { code } = await runPulumiUpWithHint(ctx.stackName, ctx.childEnv);
      if (code !== 0) {
        console.warn(`${warningMark} The main job's definition waits for ${pointTo('apply')} (pulumi up exited ${code}).`);
        engine = undefined;
      }
    }
  }
  // Under the lease, as an apply records it: the next `up` that publishes no engine keeps the one recorded.
  if (engine) {
    try {
      await recordAppliedEngine({ appConfig: ctx.appConfig, stack: ctx.stackName, projectId: ctx.projectId, key: ctx.stateKey, engine });
    } catch (error) {
      await stackLock.release();
      endActionWithHint(
        `The main job runs the new engine, and applied.json could not record it (${errorMessage(error)})`,
        { command: actionCommand('resume'), description: 'run it again to record it' },
        1,
      );
    }
    await pruneEngines({ appConfig: ctx.appConfig, projectId: ctx.projectId, secretKey: ctx.secretKey, applied: engine }).catch((error) =>
      console.warn(`${warningMark} The earlier engine images stay in the registry (${errorMessage(error)}).`),
    );
  }
  console.info(`\n${checkMark} Foundation created. The first deploy brings the machines up.`);

  // The database roles and connection strings, and the generated values, are made outside the state once the `up` made their containers.
  await ensureDatabaseForStack({
    env: ctx.childEnv,
    stack: ctx.stackName,
    region: ctx.appConfig.s3.region,
    projectId: ctx.projectId,
    secretKey: ctx.secretKey,
  });
  const secrets = createSecretManagerClient({ secretKey: ctx.secretKey, region: ctx.appConfig.s3.region, projectId: ctx.projectId });
  await ensureSecrets({ client: secrets });

  // Seed prompted values only after Pulumi creates the empty secret containers; skipped values stay available through `env`.
  await seedOperatorSecrets({
    secretKey: ctx.secretKey,
    projectId: ctx.projectId,
    region: ctx.appConfig.s3.region,
    values: { adminEmail: operatorSecrets.adminEmail || undefined, brevoApiKey: operatorSecrets.brevoApiKey || undefined },
  });

  await stackLock.release();
}

/**
 * The operator part of an install, on the operator key: the state bucket and the stack, the first `pulumi up`
 * and the operator's secret values. It writes no IAM. It ends by connecting the repository while the stack file is not pushed, and at the
 * first deploy while the environment never deployed.
 */
export async function runOperatorPart(context: InfraContext, operatorKey: OperatorKey, moment: OwnerMomentResult | undefined): Promise<void> {
  const { appConfig } = context;
  const environment = context.environment;
  const projectId = moment?.projectId ?? context.projectId;
  const stackName = stackNameFor(context);
  const firstInstall = context.state === 'fresh';

  const operatorSecrets: OperatorSecretValues = { adminEmail: '', brevoApiKey: '' };
  if (firstInstall) {
    operatorSecrets.adminEmail = await askAdminEmail();
    operatorSecrets.brevoApiKey = await optionalSecret('Brevo API key (optional)');
  }
  if (!firstInstall && !(await confirmOrDefault({ message: `Resume the install of ${environment}?`, default: true }))) return;

  // The operator key serves the state side too, naming this project, as it is made in one environment's. A stack whose buckets predate the
  // operator application lets it in first.
  if (!firstInstall) await endOnShutOutOfBuckets(context, operatorKey);
  const stateKey: KeyPair = stateKeyOf(operatorKey, projectId);
  const childEnv = buildProviderEnv(infraDir, {
    accessKey: operatorKey.accessKey,
    secretKey: operatorKey.secretKey,
    projectId,
    stateBackendUrl: pulumiLoginUrl(appConfig),
    organizationId: operatorKey.organizationId,
  });

  const ctx: InstallContext = {
    context,
    appConfig,
    projectId,
    secretKey: operatorKey.secretKey,
    stateKey,
    stackName,
    childEnv,
  };

  // State backend + stack
  const [engine, ...ensureBucket] = engineTaskCommand(repoRoot, 'ensure-state-bucket');
  await mustRun('Ensure Pulumi state bucket', engine, ensureBucket, childEnv, { retry: true, cwd: repoRoot });
  await mustRun('Pulumi login (S3 backend)', 'pulumi', ['login', pulumiLoginUrl(appConfig)], childEnv, { retry: true });
  const selected = spawnSync('pulumi', ['stack', 'select', stackName], { cwd: infraDir, env: childEnv, stdio: 'ignore' });
  if (selected.status !== 0) await mustRun('Pulumi stack init', 'pulumi', ['stack', 'init', stackName], childEnv);
  writeStackFileProjectId(environment, projectId);

  // Stack config only needs a non-secret install marker: identity ids come from the IAM API.
  const ciKey = moment?.ciKey;
  await copyDeployKeyForMainJob(context, operatorKey, projectId, ciKey);
  // Set once: a new value on each resume would change the committed stack file and offer a commit every time.
  if (!context.hasCiKey && ciKey?.accessKey) {
    await mustRun(
      'Mark the install complete',
      'pulumi',
      ['config', 'set', 'infra:bootstrapComplete', new Date().toISOString(), '--stack', stackName],
      childEnv,
    );
  }

  // Base infrastructure provisioning
  const runNow = await confirmOrDefault({
    message: firstInstall ? 'Create the database, network and load balancer now?' : 'Bring the foundation up to date now (pulumi up)?',
    default: firstInstall,
  });
  if (!runNow) {
    console.info(
      `  ${pc.dim(`${pointTo('resume')} creates it later; the stack file is connected now, so every checkout sees ${environment} installed.`)}`,
    );
    await connectRepository(environment);
    return;
  }
  await provisionBaseInfra(ctx, operatorSecrets);
  const installed = { ...context, projectId };
  if (firstInstall) await printLaunchChecklist(installed);
  await connectRepository(environment);
  if (firstInstall || (await awaitsFirstDeploy(installed, operatorKey))) await offerFirstDeploy(installed);
}

/**
 * Copy a deploy key the Owner moment made into the engine folder, where the main job's definition references it. Both an install
 * and a rotation of keys make one, and a rotation deletes the key the copy held before, so a rotation that skipped this would leave the
 * main job's runs a dead key. The secret key is shown only when the key is made, so a failed copy takes another rotation of keys.
 * @returns false when the copy failed, which it reports
 */
export async function copyDeployKeyForMainJob(
  context: InfraContext,
  operatorKey: OperatorKey,
  projectId: string,
  ciKey: { accessKey: string; secretKey: string } | undefined,
): Promise<boolean> {
  if (!ciKey?.accessKey || !ciKey.secretKey) return true;
  const { appConfig } = context;
  const secrets = createSecretManagerClient({ secretKey: operatorKey.secretKey, region: appConfig.s3.region, projectId });
  return storeDeployKeyCopy(secrets, ciKey).then(
    () => true,
    (error) => {
      console.warn(
        `${warningMark} Could not copy the deploy key for the main job (${errorMessage(error)}); ${pointTo('rotate-keys')} makes a new key and copies it.`,
      );
      return false;
    },
  );
}

/**
 * Record a rotation of keys beside the live record, under the lease, with the operator key. It is stamped with the time Object Storage
 * stored the lease, which is taken after the Owner moment deleted the old keys: what a lost key wrote is older, whatever this machine's clock says.
 * @throws when the lease answers no stored time, as when an Unlock removed it: nothing is recorded
 */
export async function recordKeyRotation(context: InfraContext, operatorKey: OperatorKey): Promise<void> {
  const { appConfig, projectId } = context;
  const stack = stackNameFor(context);
  const state = stateKeyOf(operatorKey, projectId);
  const lock = await acquireStackLockOrEnd({
    appConfig,
    ...state,
    stack,
    operation: 'rotate-keys',
    refusal: `The keys were replaced, but no rotation was recorded: run ${pointTo('unlock')}, then ${pointTo('rotate-keys')} again.`,
  });
  try {
    const s3 = await makeControlClient(appConfig.s3.region, state.accessKey, state.secretKey);
    const bucket = deriveInfra(appConfig).naming.bootDiagBucket;
    const now = await readObjectModified(s3, bucket, lockKey(stack));
    if (!now) throw new Error(`the lease of ${stack} is gone and no rotation was recorded: run ${pointTo('rotate-keys')} again`);
    const rotations = await recordRotation({ s3, bucket, stack, kind: 'keys', by: controlActor(), now });
    console.info(
      `${checkMark} Rotation ${rotations.counter} recorded: the deploy that follows replaces every machine, the backend's with the new uploads key.`,
    );
  } finally {
    await lock.release();
  }
}
