// review status:unreviewed

import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestbedHandle } from '../testbed';
import pc from '../utils/colors';
import { printStep, warningMark } from '../utils/display';
import { summarizeAxe } from './axe-scan';
import { runCodeChecks } from './code-checks';
import { type AuditRun, findingsEvidence } from './findings';
import { type Evidence, ledgerFile, writeLedger } from './ledger';
import { acrossStates } from './probes/page-structure';
import type { Scope } from './scope';
import { startAudit } from './session';
import { type Visit, visitState } from './visit';

export interface AuditOptions {
  /** State ids to audit; all when empty. */
  states: string[];
  workers: number;
  /** The audit user; default the testbed's `ADMIN_EMAIL`. */
  email?: string;
}

const seconds = (since: number) => `${((Date.now() - since) / 1000).toFixed(1)}s`;

/**
 * Audits the testbed against WCAG 2.2 A and AA on the scope's states, which the caller narrowed to `options.states`,
 * and writes the conformance ledger, or `ledger-partial.json` in the results folder when the run covered part of the
 * scope or skipped a visit: an incomplete run never replaces the ledger. Resolves to the exit code: 1 when a visit
 * was skipped.
 */
export async function runAudit(run: AuditRun, scope: Scope, testbed: TestbedHandle, options: AuditOptions) {
  const startedAt = Date.now();
  // A build is as old as its last `vite build`: say so, since a stale one audits old code without a sign
  const builtAt = statSync(join(run.repoRoot, 'frontend/dist/index.html'), { throwIfNoEntry: false })?.mtime;
  printStep('auditing', `${testbed.frontendUrl}, frontend build of ${builtAt?.toLocaleString() ?? 'unknown date'}`);

  const session = await startAudit(run.repoRoot, scope, { email: options.email, env: testbed.env });

  const errors: Record<string, string> = {};

  /** One visit: a state in a color mode. Dark visits measure contrast only. */
  const visits = (['light', 'dark'] as const).flatMap((mode) => scope.states.map((state) => ({ state, mode })));
  // Each result at its visit's index: visits finish in any order, and scope order keeps the ledger stable between runs
  const results: (Visit | undefined)[] = visits.map(() => undefined);
  let next = 0;

  /** Takes visits from the shared queue until it is empty. */
  const worker = async () => {
    for (let index = next++; index < visits.length; index = next++) {
      const { state, mode } = visits[index];
      const visitStartedAt = Date.now();
      const label = `${state.id} (${mode})`;
      try {
        results[index] = await visitState(run, session, state, mode);
        console.info(`  ${label} ${pc.dim(seconds(visitStartedAt))}`);
      } catch (error) {
        errors[label] = error instanceof Error ? error.message.split('\n')[0] : String(error);
        console.info(`  ${warningMark} ${label} skipped: ${errors[label]}`);
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: options.workers }, worker));
  } finally {
    await session.close();
  }

  const visited = results.filter((result) => result !== undefined);
  mkdirSync(run.resultsDir, { recursive: true });
  const axe = summarizeAxe(visited.map(({ scan }) => scan));
  writeFileSync(join(run.resultsDir, 'axe.json'), `${JSON.stringify({ ...axe.report, errors }, null, 2)}\n`);
  const evidence = new Map<string, Evidence[]>();
  const findings = findingsEvidence(acrossStates(visited.flatMap((result) => result.findings)));
  for (const entry of [...axe.evidence, ...findings, ...runCodeChecks(run, scope.sources)]) {
    for (const id of entry.criteria) evidence.set(id, [...(evidence.get(id) ?? []), entry.evidence]);
  }

  // The ledger describes the whole scope, so a run that covered only part of it writes a separate file
  const skipped = Object.keys(errors).length;
  const target = options.states.length > 0 || skipped ? join(run.resultsDir, 'ledger-partial.json') : join(run.repoRoot, ledgerFile);
  const ledger = writeLedger(
    run.repoRoot,
    evidence,
    scope.states.map((state) => state.id),
    target,
  );

  const count = (status: string | null) => ledger.criteria.filter((row) => row.status === status).length;
  console.info();
  console.info(
    `  ${ledger.criteria.length} criteria: ${count('supports')} supports, ${count('partially-supports')} partially ` +
      `supports, ${count('not-applicable')} not applicable, ${count(null)} open`,
  );
  for (const row of ledger.criteria.filter((r) => r.status === 'partially-supports')) {
    const failures = row.evidence.filter((e) => e.result === 'fail').map((e) => e.summary);
    console.info(`    ${row.id} ${row.name}: ${pc.dim(failures.join(' '))}`);
  }
  console.info();
  printStep('ledger', target);
  printStep('results', run.resultsDir);
  printStep('done', `in ${seconds(startedAt)}${skipped ? `, ${skipped} visits skipped` : ''}`);
  return skipped ? 1 : 0;
}
