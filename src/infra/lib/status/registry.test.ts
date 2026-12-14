// review status:unreviewed

import { describe, expect, it } from 'vitest';
import type { ComponentsFact } from './providers/components';
import type { DbEndpointFacts } from './providers/database';
import type { EnvironmentsFacts } from './providers/environments';
import type { IdentityFacts } from './providers/identity';
import type { InventoryFacts } from './providers/inventory';
import { expectedRelease, type LiveServiceFact } from './providers/live';
import type { RunsFacts } from './providers/runs';
import type { ScheduleFacts } from './providers/schedule';
import { assembleReport, groupOf, statusProviders } from './registry';
import type { Check, ProbeSession, ScalewayFacts } from './types';

interface Facts {
  identity?: IdentityFacts;
  runs?: RunsFacts;
  schedule?: ScheduleFacts;
  inventory?: InventoryFacts;
  state?: ScalewayFacts;
  secrets?: string[];
  live?: LiveServiceFact[];
  components?: ComponentsFact;
  dns?: { host: string; resolvedIps?: string[]; loadBalancerIps?: string[] };
  db?: DbEndpointFacts;
  environments?: EnvironmentsFacts;
}

/** A fully-healthy bootstrapped staging stack; override per test. */
function base(overrides: Partial<Facts> = {}): Facts {
  return {
    identity: { observerAppId: 'app-1', keyAges: [] },
    runs: { runs: [{ id: 'r1', state: 'succeeded', environment_variables: { TARGET_SHA: 'abc123def456' } }] },
    schedule: { mainJob: true, startedAt: new Date().toISOString(), everyMinutes: 1 },
    inventory: {
      applications: [],
      groups: [],
      apiKeys: [],
      policies: [],
      machines: [],
      liveMachines: {},
      roles: [],
      organizationId: 'org-1',
    },
    state: { stateBucketExists: true, lock: { held: false } },
    secrets: [],
    live: [
      { slug: 'backend', healthUrl: 'https://api.example.com/health', probe: { status: 204, version: 'abc123def456' }, expectedSha: 'abc123def456' },
      { slug: 'frontend', healthUrl: 'https://app.example.com/health', probe: { status: 200, version: 'abc123def456' }, expectedSha: 'abc123def456' },
    ],
    components: { slug: 'backend', url: 'https://api.example.com/health?depth=full', httpStatus: 200, issues: [] },
    dns: { host: 'app.example.com', resolvedIps: ['1.2.3.4'] },
    db: { instance: 'cella-postgres', found: true, endpoints: [] },
    environments: { text: 'staging branch:main', stacks: ['staging'] },
    ...overrides,
  };
}

function session(overrides: Partial<ProbeSession> = {}): ProbeSession {
  return {
    mode: 'staging',
    appConfig: { slug: 'cella-staging' } as ProbeSession['appConfig'],
    stackState: 'bootstrapped',
    projectId: 'proj-1',
    scalewayKeyAvailable: true,
    hasDomain: true,
    scalewayFacts: async () => ({}),
    ...overrides,
  };
}

function reportFor(facts: Facts, sessionOverrides: Partial<ProbeSession> = {}) {
  const s = session(sessionOverrides);
  const factsByDomain: Record<string, unknown> = {
    config: {},
    runs: facts.runs,
    schedule: facts.schedule,
    identity: facts.identity,
    inventory: facts.inventory,
    state: facts.state,
    secrets: facts.secrets,
    live: facts.live,
    components: facts.components,
    dns: facts.dns,
    db: facts.db,
    environments: facts.environments,
  };
  const checks = statusProviders.flatMap((provider) => provider.evaluate(factsByDomain[provider.domain] as never, s));
  return assembleReport(s, checks);
}

const find = (checks: Check[], id: string): Check | undefined => checks.find((c) => c.id === id);

describe('check groups', () => {
  it('folds every check the registry reports into a group: the full status shows an ok check only through its group', () => {
    expect(
      reportFor(base())
        .checks.filter((check) => !groupOf(check.id))
        .map((check) => check.id),
    ).toEqual([]);
  });
});

describe('key degradation', () => {
  it('scaleway-tier checks are unknown (not error) without a Scaleway key', () => {
    const report = reportFor(base({ state: {}, secrets: undefined, identity: undefined, runs: undefined }), { scalewayKeyAvailable: false });
    for (const id of ['runs.last', 'identity.keyAges', 'state.bucket', 'state.lock', 'secrets.required']) {
      const check = find(report.checks, id);
      expect(check?.status).toBe('unknown');
      expect(check?.key).toBe('scaleway');
    }
    // Public HTTP checks still evaluate, so nothing scaleway drives nextAction.
    expect(report.nextAction).toBeUndefined();
  });
});

describe('DNS', () => {
  it('must not call a host fine that resolves elsewhere than the load balancer: a changed record sends the users away', () => {
    const moved = find(
      reportFor(base({ dns: { host: 'app.example.com', resolvedIps: ['6.6.6.6'], loadBalancerIps: ['1.2.3.4'] } })).checks,
      'dns.zone',
    );
    expect(moved?.status).toBe('error');
    expect(moved?.detail).toContain('6.6.6.6');
  });
});

describe('the last deploy', () => {
  it('points a blocked run and a failed one at logs: a blocked run’s record names the apply or the secret it waits for', () => {
    const blocked = find(
      reportFor(base({ runs: { runs: [{ id: 'r2', state: 'failed', exit_code: 2, environment_variables: { TARGET_SHA: 'abc' } }] } })).checks,
      'runs.last',
    );
    expect(blocked?.status).toBe('warn');
    expect(blocked?.nextAction?.command).toContain('logs');
    // A deploy a scheduled run started: its job run sets no target, its record names it.
    const newest = {
      run: 'r3',
      environment: 'staging',
      target: 'c'.repeat(40),
      startedAt: '2026-11-06T12:00:05Z',
      outcome: 'failed' as const,
      steps: [],
    };
    const scheduled = { id: 'r3', state: 'failed', exit_code: 1, created_at: '2026-11-06T12:00:00Z', terminated_at: '2026-11-06T12:09:00Z' };
    const failed = find(reportFor(base({ runs: { runs: [scheduled], record: { newest } } })).checks, 'runs.last');
    expect(failed?.status).toBe('error');
    expect(failed?.nextAction?.command).toContain('logs');
  });
});

describe('nextAction priority (lifecycle order)', () => {
  it('a fresh stack points at the install', () => {
    const report = reportFor(base({ state: { stateBucketExists: false }, secrets: undefined, live: undefined }), {
      stackState: 'fresh',
      projectId: undefined,
    });
    expect(report.nextAction?.command).toBe('pnpm cella infra');
    expect(find(report.checks, 'config.stackState')?.status).toBe('missing');
  });

  // It named `env` for every value, which sets none the engine makes; an apply stops while a key is owed, so `identities` comes first
  it.each([
    ['a value an operator sets', ['ADMIN_EMAIL'], 'env'],
    ['a value an apply makes', ['ADMIN_EMAIL', 'DATABASE_URL'], 'apply'],
    ['a key', ['ADMIN_EMAIL', 'DATABASE_URL', 'S3_ACCESS_KEY_ID'], 'identities'],
  ])('%s that is not set outranks the live checks and names the action that stores it', (_, secrets, action) => {
    const report = reportFor(base({ secrets }));
    expect(find(report.checks, 'secrets.required')?.status).toBe('missing');
    expect(report.nextAction?.command).toBe(`pnpm cella infra ${action}`);
  });
});

describe('live service checks', () => {
  it('a service that was not probed is unknown', () => {
    const report = reportFor(base({ live: [{ slug: 'backend', healthUrl: 'https://api.example.com/health' }] }));
    expect(find(report.checks, 'live.backend')?.status).toBe('unknown');
  });
});

describe('expectedRelease', () => {
  const commit = (sha: string) => ({ slot: 'a' as const, machine: 'm', commit: sha, retry: 0, rotation: 0 });
  // A live record with roles a move to single-process form left behind: cdc and frontend keep entries nothing updates until a deploy retires them.
  const live = { schemaVersion: 1 as const, roles: { backend: commit('79ee6cde4'), cdc: commit('c4a6d59aa'), frontend: commit('c4a6d59aa') } };
  const singleVM = { services: {}, singleVM: true };

  it('expects a service on the single-process host to serve the host release, not its own leftover entry', () => {
    expect(expectedRelease(singleVM, 'frontend', live)).toEqual({ expectedSha: '79ee6cde4', expectedFrom: 'backend' });
  });

  it('gives a co-hosted service without an entry of its own a real expectation', () => {
    expect(expectedRelease(singleVM, 'yjs', live)).toEqual({ expectedSha: '79ee6cde4', expectedFrom: 'backend' });
  });

  it('expects a service with its own machine to serve its own role release', () => {
    expect(expectedRelease(singleVM, 'backend', live)).toEqual({ expectedSha: '79ee6cde4' });
    expect(expectedRelease({ services: {}, singleVM: false }, 'frontend', live)).toEqual({ expectedSha: 'c4a6d59aa' });
  });

  it('has no expectation for a disabled service or an unread live record', () => {
    expect(expectedRelease({ services: { yjs: { enabled: false } }, singleVM: true }, 'yjs', live)).toEqual({});
    expect(expectedRelease(singleVM, 'frontend', undefined)).toEqual({ expectedSha: undefined, expectedFrom: 'backend' });
  });
});

describe('database public endpoint', () => {
  const live = (endpoints: string[], allowed?: string[]): DbEndpointFacts => ({ instance: 'cella-postgres', found: true, endpoints, allowed });

  it('a private-only instance with exposure off is ok', () => {
    expect(find(reportFor(base()).checks, 'db.publicEndpoint')).toMatchObject({ status: 'ok', detail: 'private only', key: 'scaleway' });
  });

  it('warns about a public endpoint left open while exposure is off', () => {
    const report = reportFor(base({ db: live(['51.158.210.62:6317'], []) }));
    const check = find(report.checks, 'db.publicEndpoint');
    expect(check).toMatchObject({ status: 'warn', detail: '51.158.210.62:6317 is open although exposure is off (0 ACL rule(s))' });
    expect(check?.nextAction?.description).toContain('db-close');
    expect(report.nextAction?.description).toContain('db-close');
  });

  it('is unknown when the instance could not be read or found, and absent before bootstrap', () => {
    expect(find(reportFor(base({ db: undefined })).checks, 'db.publicEndpoint')?.status).toBe('unknown');
    expect(find(reportFor(base({ db: { instance: 'cella-postgres', found: false, endpoints: [] } })).checks, 'db.publicEndpoint')?.status).toBe(
      'unknown',
    );
    expect(find(reportFor(base(), { stackState: 'partial' }).checks, 'db.publicEndpoint')).toBeUndefined();
  });
});
