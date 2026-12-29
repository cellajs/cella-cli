// review:unreviewed

import type { LiveRecord } from '../lib/deploy/live-record';
import { menuPath } from '../lib/operator-actions';
import { keyListRuntimeSecrets, type RuntimeSecretDefinition } from '../lib/runtime-secrets';
import type { PutSecretValueInput } from '../lib/scaleway/scaleway-secret-manager';
import { runtimeFolder } from '../lib/scaleway/secret-paths';
import type { RecordedKeyStep } from '../lib/stack/control-store';
import { errorMessage } from '../lib/utils/errors';
import { type EnsureSecretsClient, generateSecretValue } from './ensure-secrets';

/**
 * One run of a key list's rotation. `add` puts a new key in the second place, `promote` moves it to the first, where it encrypts, and `drop`
 * takes the older one out. A deploy that replaces every machine stands between them: while it runs, a machine that still holds the old list
 * must decrypt what a machine with the new list wrote.
 */
export type KeyListStep = 'add' | 'promote' | 'drop';

const stepAfter: Record<RecordedKeyStep, KeyListStep> = { added: 'promote', promoted: 'drop', dropped: 'add' };
const recordOf: Record<KeyListStep, RecordedKeyStep> = { add: 'added', promote: 'promoted', drop: 'dropped' };

/** The step after the last recorded one; a list never rotated starts with `add`. */
export function keyListStepAfter(recorded: RecordedKeyStep | undefined): KeyListStep {
  return stepAfter[recorded ?? 'dropped'];
}

/** The step the run after this one does. */
export function followingStep(step: KeyListStep): KeyListStep {
  return keyListStepAfter(recordOf[step]);
}

/**
 * The value the next step gives a stored key list.
 * @param fresh makes the new key, called by `add` alone
 * @throws when the list holds another number of keys than the recorded step left
 */
export function nextKeyList(opts: { secretName: string; recorded: RecordedKeyStep | undefined; stored: string; fresh: () => string }): string {
  const step = keyListStepAfter(opts.recorded);
  const keys = opts.stored
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean);
  const expected = step === 'add' ? 1 : 2;
  if (keys.length !== expected) {
    throw new Error(
      `${opts.secretName}: ${opts.recorded ? `the last recorded step is '${opts.recorded}'` : 'no step is recorded'}, which goes with ${expected} listed key(s), and the stored value has ${keys.length}. Nothing was changed: repair the value in Secret Manager by hand`,
    );
  }
  if (step === 'add') return [...keys, opts.fresh()].join(',');
  return (step === 'promote' ? keys.toReversed() : keys.slice(0, 1)).join(',');
}

/** The next step of every key list, with the value it writes to each secret. A value is never printed. */
export interface KeyListPlan {
  step: KeyListStep;
  writes: Array<{ secretId: string; secretName: string; value: string }>;
}

/**
 * Read every runtime secret with `rotatable: list` and plan the step after the recorded one, the same for all. It writes nothing.
 * @throws when a list has no value yet, or does not hold what the recorded step left
 */
export async function planKeyLists(opts: {
  client: Pick<EnsureSecretsClient, 'getSecretByName' | 'accessLatestValue'>;
  recorded: RecordedKeyStep | undefined;
  secrets?: readonly RuntimeSecretDefinition[];
}): Promise<KeyListPlan> {
  const { client, recorded } = opts;
  const writes: KeyListPlan['writes'] = [];
  for (const { secretName } of keyListRuntimeSecrets(opts.secrets)) {
    const container = await client.getSecretByName(secretName, runtimeFolder);
    if (!container || (container.version_count ?? 0) === 0) throw new Error(`${secretName} has no value yet: "${menuPath('apply')}" makes it`);
    const stored = await client.accessLatestValue(container.id);
    writes.push({ secretId: container.id, secretName, value: nextKeyList({ secretName, recorded, stored, fresh: generateSecretValue }) });
  }
  return { step: keyListStepAfter(recorded), writes };
}

/**
 * The roles whose machine was booted before the last rotation, which `promote` and `drop` wait for. Such a machine cannot decrypt under a key
 * added since. A jobs service without the promoted list logs that every value is under the first key while that is the older one: a drop would
 * then leave every stored value unreadable.
 */
export function rolesBehind(step: KeyListStep, live: Pick<LiveRecord, 'roles'>, counter: number): string[] {
  if (step === 'add') return [];
  return Object.entries(live.roles).flatMap(([role, { rotation }]) => (rotation < counter ? [role] : []));
}

/**
 * Write a planned step, then record it. The version before stays in Secret Manager, disabled: a drop that came too early is repaired from it.
 * @param opts.record records the step beside the live record, which raises the rotation counter
 * @throws when a write or the record fails, with how to put the values back: a written step without its record would be done twice
 */
export async function writeKeyLists<TRecorded>(opts: {
  client: { putSecretValue(input: PutSecretValueInput): Promise<unknown> };
  plan: KeyListPlan;
  record: (step: RecordedKeyStep) => Promise<TRecorded>;
}): Promise<TRecorded> {
  const { step, writes } = opts.plan;
  try {
    for (const { secretId, value } of writes) {
      await opts.client.putSecretValue({ secretId, value, description: `Key list: ${step} by rotate-data-keys`, disablePrevious: true });
    }
    return await opts.record(recordOf[step]);
  } catch (error) {
    throw new Error(
      `the '${step}' step ended before it was recorded (${errorMessage(error)}). In Secret Manager, store the value from before this run as a new version of ${writes.map(({ secretName }) => secretName).join(', ')}, then run the action again`,
      { cause: error },
    );
  }
}
