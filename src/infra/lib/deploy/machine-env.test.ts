// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { blocked } from '../../tasks/compose-env';
import { fakeConfig } from '../../tests/helpers/fake-config';
import { runtimeSecretsForConsumer } from '../runtime-secrets';
import { uploadsKeySecrets } from '../runtime-secrets-config';
import { servicesByName } from '../services';
import { composeMachineEnvs, machineEnvEntries } from './machine-env';
import { mainJobExit } from './main-job';

const everyService = Object.fromEntries([...servicesByName.keys()].map((slug) => [slug, { enabled: true }]));

/** A value for every name, so each env file holds exactly the names its machine carries. */
const valuesFor = (machines: ReturnType<typeof machineEnvEntries>) =>
  new Map<string, string>(machines.flatMap((machine) => machine.entries.map((entry) => [entry.secretName, `value-of-${entry.secretName}`] as const)));

const namesIn = (file: string) =>
  file
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('=')[0]);

/** The names a set of services reads, from the registry: each one's runtime secrets, and the uploads key where one signs uploads. */
const registryNames = (services: string[]) => {
  const names = new Set(services.flatMap((slug) => runtimeSecretsForConsumer(slug as never).map((secret) => secret.envVar)));
  if (services.some((slug) => servicesByName.get(slug as never)?.s3Access)) for (const half of uploadsKeySecrets) names.add(half.envVar);
  return names;
};

describe("a machine's env file", () => {
  it('holds on its own machine exactly the names its service reads in the registry, no other service’s', () => {
    const machines = machineEnvEntries(fakeConfig({ services: everyService }));
    const { files } = composeMachineEnvs(machines, valuesFor(machines));
    expect(Object.keys(files).sort()).toEqual([...servicesByName.keys()].sort());
    for (const [service, file] of Object.entries(files)) expect(new Set(namesIn(file)), service).toEqual(registryNames([service]));
  });

  it('holds on the singleVM host the names of every service it carries, and the host is the one machine', () => {
    const machines = machineEnvEntries(fakeConfig({ services: everyService, singleVM: true }));
    const { files } = composeMachineEnvs(machines, valuesFor(machines));
    const [host, ...others] = Object.keys(files);
    expect(others).toEqual([]);
    expect(new Set(namesIn(files[host ?? ''] ?? ''))).toEqual(registryNames([...servicesByName.keys()]));
  });

  it('writes each value single-quoted for Compose to read literally, and blocks a value that would end the quote', () => {
    const machines = machineEnvEntries(fakeConfig({ services: everyService }));
    const values = valuesFor(machines);
    values.set('cookie-secret', 'ab${X:?boom}cd #tail');
    expect(Object.values(composeMachineEnvs(machines, values).files).join('').split('\n')).toContain("COOKIE_SECRET='ab${X:?boom}cd #tail'");
    values.set('cookie-secret', "ab' X='cd");
    expect(composeMachineEnvs(machines, values).owed.join('\n')).toMatch(
      /single quote or end in a backslash, which the env file cannot carry: COOKIE_SECRET \[cookie-secret\]/,
    );
  });

  it('ends the deploy blocked, naming every required value owed, before any machine is made', () => {
    const machines = machineEnvEntries(fakeConfig({ services: everyService }));
    const values = valuesFor(machines);
    values.delete('cookie-secret');
    values.set('cdc-secret', 'two\nlines');
    const error = blocked(composeMachineEnvs(machines, values).owed);
    expect(error.exitCode).toBe(mainJobExit.blocked);
    expect(error.message).toContain('COOKIE_SECRET [cookie-secret]');
    expect(error.message).toContain('CDC_SECRET [cdc-secret]');
  });
});
