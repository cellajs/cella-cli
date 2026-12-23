// review:unreviewed

import { describe, expect, it } from 'vitest';
import { rejectPortCollisions } from '../../lib/description/resolve';
import { serviceSchema } from '../../lib/description/schema';
import { fakeService as base } from '../helpers/fake-config';

// The backend's server-to-server routes (the CDC socket, the Yjs relay's materialize) listen on a port of their own,
// which only the private ACL-guarded LB pool forwards to; the public pools forward the app port alone.
describe('internal listener routing', () => {
  it('must not accept an internal listener that shares a port with any service', () => {
    expect(() => rejectPortCollisions({ a: { ...base, internalPort: 4000 } })).toThrow(/port of its own/);
    expect(() => rejectPortCollisions({ a: { ...base, internalPort: 4005 }, b: { ...base, port: 4005 } })).toThrow(/port of its own/);
    expect(() => rejectPortCollisions({ a: { ...base, internalPort: 4005 }, b: { ...base, port: 4001, internalPort: 4005 } })).toThrow(
      /port of its own/,
    );
    expect(serviceSchema.shape.internalPort.safeParse(70000).success).toBe(false);
    // Positive control: a port of its own passes.
    expect(() => rejectPortCollisions({ a: { ...base, internalPort: 4005 }, b: { ...base, port: 4001 } })).not.toThrow();
  });

  it("must not accept a service whose agent port is another service's port: the host publishes them side by side", () => {
    expect(() => rejectPortCollisions({ a: { ...base, port: 4000 }, b: { ...base, port: 9000 } })).toThrow(/agent port on 9000/);
    expect(() => rejectPortCollisions({ a: { ...base, port: 61000 } })).toThrow(/outside the port range/);
  });
});
