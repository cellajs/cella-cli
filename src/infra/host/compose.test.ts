// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { appComposeFile } from '../compose/compose';
import { renderCompose } from '../compose/synth';
import { machineRoles } from '../lib/machine-roles';
import { fakeConfig } from '../tests/helpers/fake-config';
import { hostCompose } from './compose';
import { postgresImage } from './database';

// The Compose file a host runs for the fixture app, with every service enabled: a rendering change shows in the engine's pull request as
// a change to these files
describe('the host Compose file', () => {
  it.each([
    [true, 'single'],
    [false, 'split'],
  ])('with singleVM %s is the recorded one, which `vitest -u` rewrites', async (singleVM, form) => {
    const roles = machineRoles(fakeConfig({ singleVM, services: {} }));
    const file = hostCompose(appComposeFile, roles, { postgres: postgresImage, caddy: 'caddy:test' }, ['app.example.com']);
    await expect(renderCompose(file, 'cella infra host compose')).toMatchFileSnapshot(`../tests/fixtures/app/host-compose.${form}.expected.yml`);
  });
});
