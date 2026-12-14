// review:unreviewed

import { describe, expect, it } from 'vitest';
import type { Check, StatusReport } from '../lib/status/types';
import { formatHome, type HomeFacts, upNextOf } from './home';

const ok = (id: string, title: string, detail: string, subject?: string): Check => ({
  id,
  title,
  status: 'ok',
  detail,
  ...(subject ? { subject } : {}),
});

function report(checks: Check[], nextAction?: StatusReport['nextAction']): StatusReport {
  return {
    mode: 'production',
    generatedAt: '2026-11-08T10:00:00Z',
    stackState: 'bootstrapped',
    checks,
    nextAction,
    summary: { ok: 0, warn: 0, missing: 0, unknown: 0, error: 0 },
  };
}

const refs = [
  { sha: 'c19588d491aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ref: 'refs/tags/0.34.0' },
  { sha: 'a6696b654eaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ref: 'refs/tags/0.35.0' },
  { sha: '4be21c0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ref: 'refs/heads/main' },
];

const healthy: HomeFacts = {
  keyConfigured: true,
  refs,
  live: {
    schemaVersion: 1,
    roles: { backend: { slot: 'b', machine: 'm1', commit: 'c19588d', retry: 0, rotation: 2 } },
    updatedAt: '2026-11-02T15:53:00Z',
  },
  report: report([
    ok('inventory.applications', 'Applications', 'only the declared ones'),
    ok('identity.keyAges', 'Key ages', 'fine'),
    ok('runs.last', 'Last deploy', 'deployed c19588d491', 'c19588d491aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
    ok('live.backend', 'Service backend', 'serving c19588d'),
    ok('live.frontend', 'Service frontend', 'serving c19588d'),
    ok('live.components', 'Primary components', 'all healthy'),
    ok('db.publicEndpoint', 'DB public endpoint', 'private only'),
    ok('state.lock', 'Lease', 'free'),
  ]),
};

describe('formatHome', () => {
  it("shows a security check's headline", () => {
    const finding: Check = {
      ...ok('inventory.keys', 'API keys', ''),
      status: 'error',
      detail: '…',
      headline: '2 operator keys outlive a day',
    };
    const facts: HomeFacts = { ...healthy, report: report([...healthy.report.checks, finding]) };
    expect(formatHome(facts).join('\n')).toContain('2 operator keys outlive a day');
  });
});

describe('upNextOf', () => {
  it('maps a next action to the menu action it runs, and nothing else', () => {
    expect(upNextOf(report([], { description: 'Read how it ended', command: 'pnpm cella infra logs --mode production', action: 'logs' }))).toEqual({
      action: 'logs',
      description: 'Read how it ended',
    });
    expect(upNextOf(report([], { description: 'Do it by hand', command: 'scw rdb ...' }))).toBeUndefined();
    expect(upNextOf(report([]))).toBeUndefined();
  });

  it('names the deploy by its release: one under way to follow, a failed one to read the boot log of', () => {
    const deploying = report([ok('runs.last', 'Last deploy', 'a6696b654e is deploying', 'a6696b654eaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')]);
    expect(upNextOf(deploying, refs)).toEqual({ action: 'deploy-now', description: 'Follow the deploy of 0.35.0' });
    const failed = report([{ ...deploying.checks[0]!, status: 'error', detail: 'a6696b654e failed' }], {
      description: 'Read how it ended',
      command: 'pnpm cella infra logs',
      action: 'logs',
    });
    expect(upNextOf(failed, refs)).toEqual({ action: 'logs', description: 'Read the boot log of 0.35.0' });
  });

  it('sends a person to the full status when only the security checks found something', () => {
    const findings = report([{ ...ok('inventory.keys', 'API keys', ''), status: 'error', detail: 'a durable key' }]);
    expect(upNextOf(findings)).toEqual({ action: 'status', description: 'Review the security finding' });
  });
});
