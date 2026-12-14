// review status:unreviewed

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RdbAclRule, RdbEndpoint, RdbInstance } from './scaleway/scaleway-rdb';
import { detectDbPublicEndpoint } from './stack/bootstrap-stack-state';
import { infraDir } from './utils/paths';
import { pollUntil } from './utils/retry';

/**
 * Gitignored per-environment stack config overlay carrying the DB-exposure keys, applied with `pulumi up --config-file`.
 * The committed `Pulumi.<env>.yaml` never records an open endpoint, so any normal deploy leaves the exposure config off.
 */
export function exposureOverlayPath(environment: string): string {
  return join(infraDir, `Pulumi.${environment}.exposure.yaml`);
}

/** True when the exposure overlay, else the committed stack config (stacks predating the overlay), turns the public endpoint on. */
export function dbExposureConfigured(environment: string, stackYaml?: string): boolean {
  const overlayPath = exposureOverlayPath(environment);
  return detectDbPublicEndpoint(existsSync(overlayPath) ? readFileSync(overlayPath, 'utf8') : stackYaml);
}

/** The instance's public endpoints: its load-balancer ones. The private-network endpoint every service connects through never qualifies. */
export function publicEndpoints(instance: Pick<RdbInstance, 'endpoints'>): RdbEndpoint[] {
  return (instance.endpoints ?? []).filter((endpoint) => endpoint.load_balancer != null && endpoint.private_network == null);
}

/** `host:port` of an endpoint, for messages. */
export function endpointAddress(endpoint: RdbEndpoint): string {
  return `${endpoint.hostname || endpoint.ip || endpoint.id}:${endpoint.port ?? '?'}`;
}

/** Whether a re-read instance shows a finished close: `ready` again, with no public endpoint left. */
export function closureVerdict(instance: RdbInstance): { closed: boolean; remaining: RdbEndpoint[] } {
  const remaining = publicEndpoints(instance);
  return { closed: instance.status === 'ready' && remaining.length === 0, remaining };
}

/** Re-reads of the instance until a condition holds; `last` is the newest read, for the error that names its status. */
function instancePoller(
  fx: { getInstance(): Promise<RdbInstance>; sleep?: (ms: number) => Promise<void> },
  opts: { attempts?: number; intervalMs?: number },
) {
  const poll = { attempts: opts.attempts ?? 60, intervalMs: opts.intervalMs ?? 5_000, sleep: fx.sleep };
  let last: RdbInstance | undefined;
  return {
    last: () => last,
    waitFor: (done: (instance: RdbInstance) => boolean) =>
      pollUntil(async () => {
        last = await fx.getInstance();
        return done(last) ? last : undefined;
      }, poll),
  };
}

/** An endpoint a client can dial: its address and port are set, which Scaleway does once the load balancer runs. */
const dialable = (endpoint: RdbEndpoint) => Boolean((endpoint.hostname || endpoint.ip) && endpoint.port);

/** The RDB calls the open makes, injected so the order and the refusal are testable without Scaleway. */
export interface OpenEndpointEffects {
  getInstance(): Promise<RdbInstance>;
  listAclRules(): Promise<RdbAclRule[]>;
  createEndpoint(): Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  log(line: string): void;
}

/**
 * Make a public endpoint unless the instance has one, then re-read it until it is `ready` with the endpoint dialable; throws when it never gets
 * there.
 * @throws when the instance has no ACL rule: Scaleway would open the endpoint to every address.
 */
export async function openPublicEndpoint(
  fx: OpenEndpointEffects,
  opts: { attempts?: number; intervalMs?: number } = {},
): Promise<{ endpoint: RdbEndpoint; created: boolean }> {
  const { waitFor, last } = instancePoller(fx, opts);
  const first = await waitFor((instance) => instance.status === 'ready');
  if (!first) throw new Error(`the database instance stays '${last()?.status}', so no endpoint was made`);
  const created = publicEndpoints(first).length === 0;
  if (created) {
    if ((await fx.listAclRules()).length === 0) {
      throw new Error('the database instance has no ACL rule, so no endpoint was made: Scaleway would open it to every address');
    }
    fx.log('making a public endpoint');
    await fx.createEndpoint();
  }
  const open = await waitFor((instance) => instance.status === 'ready' && publicEndpoints(instance).some(dialable));
  const endpoint = open && publicEndpoints(open).find(dialable);
  if (!endpoint) throw new Error(`the database instance is '${last()?.status}' with no dialable public endpoint`);
  return { endpoint, created };
}

/** The RDB calls the close makes, injected so the order and the verification are testable without Scaleway. */
export interface CloseEndpointsEffects {
  getInstance(): Promise<RdbInstance>;
  deleteEndpoint(endpointId: string): Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  log(line: string): void;
}

/**
 * Delete every public endpoint of the instance, then re-read it until it is `ready` with none left; throws when it never gets there. Each delete
 * waits for a `ready` instance first, as Scaleway refuses an endpoint change while the instance is still configuring.
 */
export async function closePublicEndpoints(
  fx: CloseEndpointsEffects,
  opts: { attempts?: number; intervalMs?: number } = {},
): Promise<{ deleted: string[] }> {
  const { waitFor, last } = instancePoller(fx, opts);
  const deleted: string[] = [];
  const first = await waitFor((instance) => instance.status === 'ready');
  if (!first) throw new Error(`the database instance stays '${last()?.status}', so no endpoint was deleted`);
  for (const endpoint of publicEndpoints(first)) {
    if (deleted.length > 0 && !(await waitFor((instance) => instance.status === 'ready'))) {
      throw new Error(`the database instance stays '${last()?.status}' after deleting ${deleted.join(', ')}`);
    }
    fx.log(`deleting public endpoint ${endpointAddress(endpoint)} (${endpoint.id})`);
    await fx.deleteEndpoint(endpoint.id);
    deleted.push(endpointAddress(endpoint));
  }
  if (!(await waitFor((instance) => closureVerdict(instance).closed))) {
    const final = last();
    const remaining = final ? publicEndpoints(final).map(endpointAddress) : [];
    throw new Error(`the database instance is '${final?.status}' with public endpoint(s) ${remaining.join(', ') || 'none'} left after the delete`);
  }
  return { deleted };
}
