// review status:unreviewed

import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import type { RdbClient, RdbEndpoint, RdbInstance } from './scaleway/scaleway-rdb';
import { infraDir } from './utils/paths';
import { pollUntil } from './utils/retry';

/**
 * Gitignored per-environment stack config overlay carrying the DB-exposure keys, applied with `pulumi up --config-file`.
 * The committed `Pulumi.<env>.yaml` never records an open endpoint, so any normal deploy leaves the exposure config off.
 */
export function exposureOverlayPath(environment: string): string {
  return join(infraDir, `Pulumi.${environment}.exposure.yaml`);
}

/** True while the exposure overlay exists: the one record of an opened database. */
export function dbExposureConfigured(environment: string): boolean {
  return existsSync(exposureOverlayPath(environment));
}

/** The instance's public endpoints: its load-balancer ones. The private-network endpoint every service connects through never qualifies. */
export function publicEndpoints(instance: Pick<RdbInstance, 'endpoints'>): RdbEndpoint[] {
  return (instance.endpoints ?? []).filter((endpoint) => endpoint.load_balancer != null && endpoint.private_network == null);
}

/** `host:port` of an endpoint, for messages. */
export function endpointAddress(endpoint: RdbEndpoint): string {
  return `${endpoint.hostname || endpoint.ip || endpoint.id}:${endpoint.port ?? '?'}`;
}

/** How often the helpers re-read the instance: every five seconds, for five minutes. */
const pollAttempts = 60;
const pollIntervalMs = 5_000;

/** Re-reads of the instance until a condition holds; `last` is the newest read, for the error that names its status. */
function instancePoller(client: Pick<RdbClient, 'getInstance'>, instanceId: string) {
  let last: RdbInstance | undefined;
  return {
    last: () => last,
    waitFor: (done: (instance: RdbInstance) => boolean) =>
      pollUntil(
        async () => {
          last = await client.getInstance(instanceId);
          return done(last) ? last : undefined;
        },
        { attempts: pollAttempts, intervalMs: pollIntervalMs },
      ),
  };
}

/** An endpoint a client can dial: its address and port are set, which Scaleway does once the load balancer runs. */
const dialable = (endpoint: RdbEndpoint) => Boolean((endpoint.hostname || endpoint.ip) && endpoint.port);

/**
 * Make a public endpoint unless the instance has one, then re-read it until it is `ready` with the endpoint dialable; throws when it never gets
 * there.
 * @throws when the instance has no ACL rule: Scaleway would open the endpoint to every address.
 */
export async function openPublicEndpoint(
  client: Pick<RdbClient, 'getInstance' | 'listAclRules' | 'createLoadBalancerEndpoint'>,
  instanceId: string,
  log: (line: string) => void,
): Promise<{ endpoint: RdbEndpoint; created: boolean }> {
  const { waitFor, last } = instancePoller(client, instanceId);
  const first = await waitFor((instance) => instance.status === 'ready');
  if (!first) throw new Error(`the database instance stays '${last()?.status}', so no endpoint was made`);
  const created = publicEndpoints(first).length === 0;
  if (created) {
    if ((await client.listAclRules(instanceId)).length === 0) {
      throw new Error('the database instance has no ACL rule, so no endpoint was made: Scaleway would open it to every address');
    }
    log('making a public endpoint');
    await client.createLoadBalancerEndpoint(instanceId);
  }
  const open = await waitFor((instance) => instance.status === 'ready' && publicEndpoints(instance).some(dialable));
  const endpoint = open && publicEndpoints(open).find(dialable);
  if (!endpoint) throw new Error(`the database instance is '${last()?.status}' with no dialable public endpoint`);
  return { endpoint, created };
}

/**
 * Delete every public endpoint of the instance, then re-read it until it is `ready` with none left; throws when it never gets there. Each delete
 * waits for a `ready` instance first, as Scaleway refuses an endpoint change while the instance is still configuring.
 */
export async function closePublicEndpoints(
  client: Pick<RdbClient, 'getInstance' | 'deleteEndpoint'>,
  instanceId: string,
  log: (line: string) => void,
): Promise<{ deleted: string[] }> {
  const { waitFor, last } = instancePoller(client, instanceId);
  const deleted: string[] = [];
  const first = await waitFor((instance) => instance.status === 'ready');
  if (!first) throw new Error(`the database instance stays '${last()?.status}', so no endpoint was deleted`);
  for (const endpoint of publicEndpoints(first)) {
    if (deleted.length > 0 && !(await waitFor((instance) => instance.status === 'ready'))) {
      throw new Error(`the database instance stays '${last()?.status}' after deleting ${deleted.join(', ')}`);
    }
    log(`deleting public endpoint ${endpointAddress(endpoint)} (${endpoint.id})`);
    await client.deleteEndpoint(endpoint.id);
    deleted.push(endpointAddress(endpoint));
  }
  if (!(await waitFor((instance) => instance.status === 'ready' && publicEndpoints(instance).length === 0))) {
    const final = last();
    const remaining = final ? publicEndpoints(final).map(endpointAddress) : [];
    throw new Error(`the database instance is '${final?.status}' with public endpoint(s) ${remaining.join(', ') || 'none'} left after the delete`);
  }
  return { deleted };
}

/** The shortest prefix an entry may have: a /24 is the widest range it opens. */
const minPrefix = 24;

/**
 * `::ffff:a.b.c.d[/96-128]`, an IPv4-mapped IPv6 entry, as dual-stack servers log IPv4 clients. It names an IPv4
 * range, and the provider's Go net package would hand it to Scaleway as one, so it reads as `a.b.c.d/N-96`.
 */
const mappedIpv4Pattern = /^::ffff:(\d+(?:\.\d+){3})(?:\/(9[6-9]|1[01]\d|12[0-8]))?$/i;

type EntryCheck = { ok: true; cidr: string; size: number } | { ok: false; reason: string };

/** The canonical CIDR one entry names and the number of addresses it opens, after the single-entry rules. */
function checkEntry(entry: string): EntryCheck {
  const mapped = mappedIpv4Pattern.exec(entry);
  const text = mapped ? `${mapped[1]}/${Number(mapped[2] ?? 128) - 96}` : entry;
  const [ip = '', prefixText, ...extra] = text.split('/');
  const kind = isIP(ip);
  if (kind === 6) return { ok: false, reason: `'${entry}' is IPv6; the Scaleway database ACL takes IPv4 only` };
  if (kind !== 4 || extra.length) return { ok: false, reason: `not an IPv4 address or CIDR: '${entry}'` };
  const prefix = prefixText === undefined ? 32 : /^\d{1,2}$/.test(prefixText) ? Number(prefixText) : 33;
  if (prefix > 32) return { ok: false, reason: `invalid prefix in '${entry}'` };

  const size = 2 ** (32 - prefix);
  const network = Math.floor(ip.split('.').reduce((value, octet) => value * 256 + Number(octet), 0) / size) * size;
  const cidr = `${[24, 16, 8, 0].map((shift) => (network >>> shift) & 255).join('.')}/${prefix}`;
  if (network === 0 || prefix === 0) {
    return { ok: false, reason: `'${cidr}' would expose the database to the entire internet` };
  }
  if (prefix < minPrefix) return { ok: false, reason: `'${cidr}' is wider than /${minPrefix}` };
  return { ok: true, cidr, size };
}

/** Validated ACL: the canonical CIDR list, or the first refusal. */
export type AclParse = { ok: true; cidrs: string[] } | { ok: false; reason: string };

/**
 * Parse a comma-separated operator ACL into de-duplicated canonical IPv4 CIDRs, or return the first refusal. Each
 * entry becomes the network it names: a bare address gains `/32`, host bits are cleared, and an IPv4-mapped IPv6
 * entry becomes the IPv4 range it names. Refused: IPv6 and malformed input, any range opening the database to the
 * whole internet (a `/0` or the unspecified network), a prefix wider than `/24`, and entries that
 * together open more than half of IPv4. Sizes add up as written, so nested ranges count twice; they are redundant anyway. Free of prompts and I/O: the CLI checks the operator's input with it, and the
 * postgres store checks the stack config again before it creates the ACL. Scaleway's database ACL takes IPv4 CIDRs only,
 * and the provider refuses IPv6 at apply time.
 */
export function parseAclInput(raw: string): AclParse {
  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) return { ok: false, reason: 'no CIDRs provided' };

  const cidrs: string[] = [];
  let opened = 0;
  for (const entry of entries) {
    const check = checkEntry(entry);
    if (!check.ok) return check;
    if (cidrs.includes(check.cidr)) continue;
    cidrs.push(check.cidr);
    opened += check.size;
    if (opened > 2 ** 31) {
      return { ok: false, reason: `'${cidrs.join(', ')}' together would expose the database to more than half of IPv4` };
    }
  }
  return { ok: true, cidrs };
}
