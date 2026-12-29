// review:unreviewed

import { describe, expect, it } from 'vitest';
import { type RuntimeSecretDefinition, runtimeSecrets } from '../lib/runtime-secrets';
import type { RecordedKeyStep } from '../lib/stack/control-store';
import { fakeSecretStore } from '../tests/helpers/fake-secrets';
import { type KeyListStep, keyListStepAfter, nextKeyList, planKeyLists, rolesBehind, writeKeyLists } from './rotate-key-list';

const path = '/runtime/data-encryption-key';

/** The fixture app's data key as a list, beside a secret no list step may touch. */
const secrets: RuntimeSecretDefinition[] = runtimeSecrets
  .filter(({ secretName }) => secretName === 'data-encryption-key' || secretName === 'pii-hash-secret')
  .map((definition) => (definition.secretName === 'data-encryption-key' ? { ...definition, rotatable: 'list' } : definition));

const next = (recorded: RecordedKeyStep | undefined, stored: string) =>
  nextKeyList({ secretName: 'data-encryption-key', recorded, stored, fresh: () => 'new' });

describe('the step table', () => {
  const steps: [recorded: RecordedKeyStep | undefined, stored: string, step: KeyListStep, value: string][] = [
    [undefined, 'old', 'add', 'old,new'],
    ['dropped', 'old', 'add', 'old,new'],
    ['added', 'old,new', 'promote', 'new,old'],
    ['added', ' old , new ', 'promote', 'new,old'],
    ['promoted', 'new,old', 'drop', 'new'],
  ];
  it.each(steps)('after %s, "%s": %s writes "%s"', (recorded, stored, step, value) => {
    expect(keyListStepAfter(recorded)).toBe(step);
    expect(next(recorded, stored)).toBe(value);
  });

  // A step on a list the record does not describe could drop the one key that decrypts the stored values
  const rejected: [recorded: RecordedKeyStep | undefined, stored: string, count: number][] = [
    [undefined, '', 0],
    [undefined, 'a,b', 2],
    [undefined, 'a,b,c', 3],
    ['dropped', '', 0],
    ['dropped', 'a,b', 2],
    ['dropped', 'a,b,c', 3],
    ['added', '', 0],
    ['added', 'a', 1],
    ['added', 'a,', 1],
    ['added', 'a,b,c', 3],
    ['promoted', '', 0],
    ['promoted', 'a', 1],
    ['promoted', 'a,b,c', 3],
  ];
  it.each(rejected)('rejects after %s a stored "%s"', (recorded, stored, count) => {
    const told = recorded ? `the last recorded step is '${recorded}'` : 'no step is recorded';
    expect(() => next(recorded, stored)).toThrow(new RegExp(`${told}.*the stored value has ${count}\\..*by hand`));
  });
});

describe('the machines a step waits for', () => {
  const role = (rotation: number) => ({ slot: 'a' as const, machine: 'm', commit: 'c'.repeat(40), retry: 0, rotation });
  const roles = { backend: role(4), jobs: role(3) };
  const cases: [step: KeyListStep, counter: number, behind: string[]][] = [
    ['add', 4, []],
    ['promote', 3, []],
    ['promote', 4, ['jobs']],
    ['drop', 4, ['jobs']],
    ['drop', 5, ['backend', 'jobs']],
  ];
  it.each(cases)('%s at rotation %i waits for %j', (step, counter, behind) => {
    expect(rolesBehind(step, { roles }, counter)).toEqual(behind);
  });
});

describe('a rotation of the stored lists', () => {
  it('replaces the key in three recorded steps, and leaves a secret that is no list alone', async () => {
    const first = 'first-data-key-of-32-characters-x';
    const { client, writes } = fakeSecretStore({ [path]: first, '/runtime/pii-hash-secret': 'pepper' });
    const values: string[] = [];
    let recorded: RecordedKeyStep | undefined;
    for (let run = 0; run < 3; run++) {
      const plan = await planKeyLists({ client, recorded, secrets });
      recorded = await writeKeyLists({ client, plan, record: async (step) => step });
      values.push(writes[path] ?? '');
    }
    const fresh = values[2] ?? '';
    expect(fresh).toMatch(/^[\w-]{32}$/);
    expect(values).toEqual([`${first},${fresh}`, `${fresh},${first}`, fresh]);
    expect(recorded).toBe('dropped');
    expect(Object.keys(writes)).toEqual([path]);
  });

  it('must not plan a step for a list without a value: an apply makes the first key', async () => {
    const { client } = fakeSecretStore({ [path]: undefined });
    await expect(planKeyLists({ client, recorded: undefined, secrets })).rejects.toThrow(/data-encryption-key has no value yet/);
  });

  it('says how to put the value back when the step was written but not recorded: the next run would swap the keys back', async () => {
    const { client } = fakeSecretStore({ [path]: 'old,new' });
    const plan = await planKeyLists({ client, recorded: 'added', secrets });
    const record = async () => {
      throw new Error('PreconditionFailed');
    };
    await expect(writeKeyLists({ client, plan, record })).rejects.toThrow(/PreconditionFailed.*new version of data-encryption-key/);
  });
});
