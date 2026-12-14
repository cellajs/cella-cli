// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { appComposeFile } from '../compose/compose';
import { machineRoles } from '../lib/machine-roles';
import { fakeConfig } from '../tests/helpers/fake-config';
import { dbService, hostCompose, ingressService } from './compose';

// The database keeps Docker's default capabilities for its entrypoint; the ingress is the one way in from outside the host
describe('the host Compose file', () => {
  it.each([true, false])('with singleVM %s drops every capability of each app and ingress block, and publishes the ingress alone', (singleVM) => {
    const roles = machineRoles(fakeConfig({ singleVM, services: {} }));
    const { services } = hostCompose(appComposeFile, roles, { postgres: 'postgres:test', caddy: 'caddy:test' }, ['app.example.com']);
    for (const [name, block] of Object.entries(services)) {
      if (name !== dbService) expect([block.cap_drop, block.security_opt], name).toEqual([['ALL'], ['no-new-privileges:true']]);
      expect(block.ports !== undefined, name).toBe(name === ingressService);
    }
  });
});
