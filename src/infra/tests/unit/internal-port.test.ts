// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { validateServices } from '../../compose/infrastructure';
import { validateAgentPorts } from '../../compose/machine';
import { fakeService as base } from '../helpers/fake-config';

// The backend's server-to-server routes (the CDC socket, the Yjs relay's materialize) listen on a port of their own,
// which only the private ACL-guarded LB pool forwards to; the public pools forward the app port alone.
describe('internal listener routing', () => {
  it('must not accept an internal listener that shares a port with any service', () => {
    expect(() => validateServices({ a: { ...base, internalPort: 4000 } })).toThrow(/port of its own/);
    expect(() => validateServices({ a: { ...base, internalPort: 4005 }, b: { ...base, port: 4005 } })).toThrow(/port of its own/);
    expect(() => validateServices({ a: { ...base, internalPort: 4005 }, b: { ...base, port: 4001, internalPort: 4005 } })).toThrow(/port of its own/);
    expect(() => validateServices({ a: { ...base, internalPort: 70000 } })).toThrow(/not a valid port/);
    // Positive control: a port of its own passes.
    expect(() => validateServices({ a: { ...base, internalPort: 4005 }, b: { ...base, port: 4001 } })).not.toThrow();
  });

  it("must not accept a service whose agent port is another service's port: the host publishes them side by side", () => {
    expect(() => validateAgentPorts({ a: { ...base, port: 4000 }, b: { ...base, port: 9000 } })).toThrow(/agent port on 9000/);
    expect(() => validateAgentPorts({ a: { ...base, port: 61000 } })).toThrow(/outside the port range/);
  });
});
