// review:unreviewed

import { commandTitle } from '../../../utils/display';
import { bootDiagOn } from '../../lib/deploy/boot-diag';
import { readLiveRecord } from '../../lib/deploy/live-record';
import { keyListRuntimeSecrets } from '../../lib/runtime-secrets';
import { stateKeyOf } from '../../lib/scaleway/s3-client';
import { controlActor, readRotations, recordRotation } from '../../lib/stack/control-store';
import { checkMark, pc, warningMark } from '../../lib/utils/cli-output';
import { followingStep, type KeyListStep, planKeyLists, rolesBehind, writeKeyLists } from '../../tasks/rotate-key-list';
import { acquireStackLockOrEnd, confirmOrDefault, environmentSecrets, type InfraContext, pointTo, stackNameFor } from '../shared';
import { acquireAdmittedOperatorKey } from './operator-apply';
import { rotatedBy } from './rotate-secrets';
import { redeployAfterRotation } from './start-deploy';

/** What each step does, as the plan prints it. */
const stepLines: Record<KeyListStep, string> = {
  add: 'add: a new key joins the list in the second place, so every machine can decrypt with it',
  promote: 'promote: the new key moves to the first place and encrypts; the older one still decrypts',
  drop: 'drop: the older key leaves the list',
};

/** What to know before a step, printed above its question. */
const stepWarnings: Partial<Record<KeyListStep, string>> = {
  add: 'The release that serves must read the value as a list: one that takes it for a single key decrypts no stored value after this run.',
  drop: 'Drop the older key only after the jobs service logged "Data keys: every stored value is under the first key". Values still under the older key become unreadable: authenticator apps, OAuth signing keys and LTI connection keys.',
};

/**
 * Rotate the keys that encrypt stored data, one step a run (tasks/rotate-key-list.ts): add a key, promote it, drop the older one. The step
 * follows from the last recorded one and is checked against the stored lists and the machines before the question, and again under the lease.
 * It is recorded beside the live record, and the raised counter makes the deploys it starts replace every machine.
 */
export async function runRotateDataKeys(context: InfraContext): Promise<void> {
  console.info(`\n${commandTitle('infra', 'rotate-data-keys')}`);
  const lists = keyListRuntimeSecrets();
  if (lists.length === 0) {
    console.info('No runtime secret of cella/infra/description.yml has `rotatable: list`: there is no key to rotate, and nothing was changed.');
    return;
  }

  // Asked before the plan: the step is checked against the stored values, which the observer key does not read.
  const operator = await acquireAdmittedOperatorKey(context);
  const client = environmentSecrets(context, operator.secretKey);
  const { control, bucket } = await bootDiagOn(context, operator);
  const stack = stackNameFor(context);
  const readPlan = async () => {
    const [{ rotations }, { record: live }] = await Promise.all([readRotations(control, bucket, stack), readLiveRecord(control, bucket, stack)]);
    const plan = await planKeyLists({ client, recorded: rotations.dataKeys?.step });
    const behind = rolesBehind(plan.step, live, rotations.counter);
    if (behind.length > 0) {
      throw new Error(
        `the machines of ${behind.join(', ')} were booted before the last rotation, and '${plan.step}' waits until a deploy replaced them: run ${pointTo('deploy-now')}, then this action again. Nothing was changed`,
      );
    }
    return { plan, last: rotations.dataKeys };
  };

  const { plan: planned, last } = await readPlan();
  console.info(pc.dim(last ? `Last step: ${last.step}, ${rotatedBy(last)}.` : 'Never rotated.'));
  console.info();
  const rows: Array<[string, string]> = [
    ['Keys', lists.map((definition) => definition.envVar).join(', ')],
    ['This run', stepLines[planned.step]],
    ['Then', 'this action deploys the live release again, which replaces every machine'],
    ['Next run', stepLines[followingStep(planned.step)]],
  ];
  for (const [heading, line] of rows) console.info(`  ${pc.dim(heading.padEnd(10))}  ${line}`);
  console.info();
  const warning = stepWarnings[planned.step];
  if (warning) console.warn(`${warningMark} ${warning}`);
  if (planned.step === 'drop')
    console.warn('  Only a line from after the promoted list was deployed counts: before that, the older key was the first.');
  if (!(await confirmOrDefault({ message: `Run '${planned.step}' on the data keys of ${context.environment}?`, default: false }))) return;

  const lock = await acquireStackLockOrEnd({
    appConfig: context.appConfig,
    ...stateKeyOf(operator, context.projectId),
    stack,
    operation: 'rotate-data-keys',
  });
  try {
    const { plan } = await readPlan();
    if (plan.step !== planned.step) throw new Error(`another run did '${planned.step}' since the question. Nothing was changed`);
    const rotations = await writeKeyLists({
      client,
      plan,
      record: (step) => recordRotation({ s3: control, bucket, stack, kind: 'dataKeys', step, by: controlActor() }),
    });
    console.info(`\n${checkMark} '${plan.step}' is done; rotation ${rotations.counter} recorded.`);
    if (plan.step === 'drop') {
      console.info(
        '  The version of the secret from before this run stays in Secret Manager, disabled, and holds the dropped key. To restore the key, enable that version and store its value as a new version: the machines read the newest one.',
      );
    }
  } finally {
    await lock.release();
  }
  await redeployAfterRotation(context, operator);
}
