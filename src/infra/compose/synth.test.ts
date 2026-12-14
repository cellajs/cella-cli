// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { services } from '../lib/services';
import { machineComposeFile } from './compose';
import { renderCompose } from './synth';
import type { ComposeService } from './types';

describe('compose synth', () => {
  it('every logical service slug matches a compose profile', () => {
    const profiles = new Set<string>(Object.values(machineComposeFile.services).flatMap((s) => s.profiles));
    for (const service of services) expect(profiles.has(service.slug)).toBe(true);
  });

  it('published port equals the declared port for each logical service', () => {
    for (const service of services) {
      const ports = machineComposeFile.services[service.slug]?.ports;
      if (!ports) continue;
      expect(ports.some((port) => port.includes(String(service.port)))).toBe(true);
    }
  });

  it('folds every co-hosted service env onto the host block (singleVM in-process wiring)', () => {
    const hostSlug = services.find((service) => service.primaryRollout)?.slug;
    const host = hostSlug === undefined ? undefined : machineComposeFile.services[hostSlug];
    expect(host).toBeDefined();
    for (const meta of services) {
      if (!meta.coHosted) continue;
      const svc = machineComposeFile.services[meta.slug];
      for (const [key, value] of Object.entries(svc?.environment ?? {})) {
        // Process-identity keys stay off the host: SERVICE configures which entrypoint a
        // *container* boots; the folded workers boot in-process.
        if (key === 'SERVICE') {
          expect(host?.environment?.[key]).not.toBe(value);
          continue;
        }
        expect(host?.environment?.[key], `host env should carry co-hosted ${meta.slug}'s ${key}`).toBe(value);
      }
    }
  });
});

// The Compose file every machine of the fixture app runs: a rendering change shows in the engine's pull request as a change to this file
describe('the rendered Compose file', () => {
  it('of the fixture app is the recorded one, which `vitest -u` rewrites', async () => {
    await expect(renderCompose(machineComposeFile)).toMatchFileSnapshot('../tests/fixtures/app/compose.expected.yml');
  });

  const block: ComposeService = { image: 'r/x:latest', pull_policy: 'never', profiles: ['x'], restart: 'no' };
  const cases: [refusal: string, services: Record<string, ComposeService>][] = [
    // A line break in a key would add a key of its own, such as `privileged: true`
    ['an environment key holding a line break', { x: { ...block, environment: { 'A\nprivileged: true': 'v' } } }],
    ['a service name holding a carriage return', { 'x\rprivileged: true': block }],
  ];

  it.each(cases)('refuses %s', (_refusal, services) => {
    expect(() => renderCompose({ services })).toThrow(/holds a control character/);
  });

  // Compose interpolates every $ of the file: only the engine's own placeholders may hold one
  const interpolated: [refusal: string, services: Record<string, ComposeService>][] = [
    ['a $ in an environment value', { x: { ...block, environment: { V: 'pa$$word' } } }],
    ["an environment value naming another variable's placeholder", { x: { ...block, environment: { V: '${OTHER}' } } }],
    ['a placeholder outside an image, command or mounts', { x: { ...block, profiles: ['${PROFILE}'] } }],
  ];

  it.each(interpolated)('refuses %s', (_refusal, services) => {
    expect(() => renderCompose({ services })).toThrow(/holds a \$ the engine did not write/);
  });

  // YAML reads each of these plain as another type, or as another key
  const quoted: [form: string, value: string][] = [
    ['a trailing colon', 'host:'],
    ['a float without its leading digit', '.5'],
    ['a signed float without its leading digit', '+.5'],
    ['infinity', '.inf'],
    ['not a number', '.NaN'],
  ];

  it.each(quoted)('keeps %s a string', (_form, value) => {
    const text = renderCompose({ services: { x: { ...block, environment: { V: value } } } });
    expect(parse(text).services.x.environment.V).toBe(value);
  });
});
