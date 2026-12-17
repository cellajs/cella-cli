// review:unreviewed

import { z } from 'zod';
import { scrubSecretLines } from '../../agent/src/diagnostics';
import type { JobRun } from '../scaleway/serverless-jobs';
import { checkMark, crossMark } from '../utils/cli-output';
import { commitName, type RemoteRef } from './target';

/** Where runs are kept in the environment's diagnostics bucket: one folder per run, `runs/<run>/`. */
export const runsPrefix = 'runs/';

const runStepSchema = z.object({ title: z.string(), seconds: z.number(), outcome: z.enum(['ok', 'error']) });

/** One step of a run, as the record keeps it. */
type RunStep = z.infer<typeof runStepSchema>;

const runOutcomeSchema = z.enum(['running', 'deployed', 'unchanged', 'blocked', 'apply needed', 'failed']);

/**
 * How a run ended; `running` while it runs. Unchanged: every role served the target already, under the same retry counter and rotation.
 * Blocked: a required runtime value is missing, which the operator stores. Apply needed: the target describes the app otherwise than the
 * applied engine, and an apply from it publishes its description. A job run ended either way exits blocked.
 */
export type RunOutcome = z.infer<typeof runOutcomeSchema>;

const runBootDiagnosticsSchema = z.object({ service: z.string(), key: z.string().optional(), failed: z.boolean().optional() });

/** One new machine's boot diagnostics of the run's release: their key under `boot-diag/`, or none when that machine never uploaded any. */
export type RunBootDiagnostics = z.infer<typeof runBootDiagnosticsSchema>;

const runRecordSchema = z.object({
  run: z.string(),
  environment: z.string(),
  target: z.string(),
  /** The retry counter it deployed the target under; a record from before the counter was kept has none, which reads as 0. */
  retry: z.number().optional(),
  startedAt: z.string(),
  endedAt: z.string().optional(),
  outcome: runOutcomeSchema,
  steps: z.array(runStepSchema),
  failedStep: z.string().optional(),
  error: z.string().optional(),
  /** Set when a switch failed: each role's boot diagnostics of the release, which `logs` prints for a failed boot. */
  boot: z.array(runBootDiagnosticsSchema).optional(),
});

/** One run, one record: what it deployed where, each step with its duration, the step that failed, and how it ended. */
export type RunRecord = z.infer<typeof runRecordSchema>;

/** When a run started, to the second, as its id begins (`20261015T002000Z`). */
export function runStamp(now: Date): string {
  return now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
}

/** A run's id: when it started and what it deploys, so ids sort by time and say their target (`20261015T002000Z-21bae33f7c`). */
export function runId(sha: string, now = new Date()): string {
  return `${runStamp(now)}-${sha.slice(0, 10)}`;
}

/** The record's key in the diagnostics bucket. */
export function runRecordKey(run: string): string {
  return `${runsPrefix}${run}/record.json`;
}

/** The key of the log beside the record. */
export function runLogKey(run: string): string {
  return `${runsPrefix}${run}/log`;
}

/**
 * Keeps a run's record and log while it runs. Every line goes through the same scrub as a machine's boot log before it is kept, and the
 * error a run ends with does too: a record holds nothing secret.
 */
export class RunRecorder {
  private readonly current: RunRecord;
  private readonly lines: string[] = [];

  constructor(init: { run: string; environment: string; target: string; retry: number; now?: Date }) {
    this.current = {
      run: init.run,
      environment: init.environment,
      target: init.target,
      retry: init.retry,
      startedAt: (init.now ?? new Date()).toISOString(),
      outcome: 'running',
      steps: [],
    };
  }

  /** Keep one line of the run's log. */
  line(text: string): void {
    this.lines.push(scrubSecretLines(text));
  }

  /** Keep a step's end; the first step that failed is the record's failing step. */
  step(title: string, seconds: number, outcome: RunStep['outcome']): void {
    this.current.steps.push({ title, seconds, outcome });
    if (outcome === 'error') this.current.failedStep ??= title;
  }

  /** Name the release's boot diagnostics, once a switch failed. */
  boot(diagnostics: RunBootDiagnostics[]): void {
    this.current.boot = diagnostics;
  }

  /** End the run. */
  finish(outcome: Exclude<RunOutcome, 'running'>, error?: string): void {
    this.current.outcome = outcome;
    this.current.endedAt = new Date().toISOString();
    if (error) this.current.error = scrubSecretLines(error);
  }

  record(): RunRecord {
    return { ...this.current, steps: [...this.current.steps], ...(this.current.boot ? { boot: [...this.current.boot] } : {}) };
  }

  log(): string {
    return `${this.lines.join('\n')}\n`;
  }
}

/**
 * One version of a record or a log as the versioned bucket keeps it, in the order written: its body, or why it has none (a delete marker
 * when `fault` is unset, else what the body is not).
 */
export interface StoredVersion<T> {
  at: string;
  body?: T;
  fault?: string;
}

/** The first version that broke the chain of versions growing from the first: when it was written and what it changed. */
interface Rewrite {
  at: string;
  detail: string;
}

/** What a run's versions say: the newest version that grows the chain from the first, and the version that broke it when one did. */
export interface Growth<T> {
  newest: T;
  rewrite?: Rewrite;
}

/**
 * Read a record or a log by its first version: the deploy rewrites both after every step and nothing else writes them, so each version
 * grows the one before it. The reading is the newest version on that chain; the first version off it is named as a rewrite, as only a key
 * that may write the bucket (the deploy key or a stolen copy) wrote it, and no version after it is read, so a key that writes thousands
 * costs one read past the break. Undefined without a version that has a body.
 * @param grows what `next` changed of `prev`, or undefined when it only grew it.
 * @param noun what is read, named when a version deleted it (`the record`).
 */
export async function readByGrowth<T>(
  versions: AsyncIterable<StoredVersion<T>> | Iterable<StoredVersion<T>>,
  grows: (prev: T, next: T) => string | undefined,
  noun: string,
): Promise<Growth<T> | undefined> {
  let newest: T | undefined;
  for await (const version of versions) {
    const { body } = version;
    if (newest === undefined) {
      newest = body;
      continue;
    }
    if (body === undefined) return { newest, rewrite: { at: version.at, detail: version.fault ?? `deleted ${noun}` } };
    const detail = grows(newest, body);
    if (detail !== undefined) return { newest, rewrite: { at: version.at, detail } };
    newest = body;
  }
  return newest === undefined ? undefined : { newest };
}

/** The record a version of `record.json` holds, what it must parse to before it is compared; undefined for a text that holds none. */
export function parseRunRecord(text: string): RunRecord | undefined {
  try {
    return runRecordSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/**
 * What a later version of a record changed of an earlier one, or undefined when it only added steps, the boot diagnostics or the end. The
 * deploy writes an ended record once, so after the end only the same record again grows it.
 */
export function recordGrows(prev: RunRecord, next: RunRecord): string | undefined {
  if (prev.outcome !== 'running') return JSON.stringify(next) === JSON.stringify(prev) ? undefined : 'changed the record after its end';
  for (const key of ['run', 'environment', 'target', 'retry', 'startedAt'] as const) if (prev[key] !== next[key]) return `changed ${key}`;
  for (const [index, step] of prev.steps.entries()) {
    const later = next.steps[index];
    if (!later) return `dropped step "${step.title}"`;
    if (later.title !== step.title || later.seconds !== step.seconds || later.outcome !== step.outcome) return `changed step "${step.title}"`;
  }
  if (prev.failedStep && next.failedStep !== prev.failedStep) return 'changed the failed step';
  if (prev.boot && JSON.stringify(next.boot) !== JSON.stringify(prev.boot)) return 'changed the boot diagnostics';
  return undefined;
}

/** What a later version of a log changed of an earlier one, or undefined when it only appended lines. */
export function logGrows(prev: string, next: string): string | undefined {
  return next.startsWith(prev) ? undefined : 'changed the log';
}

/** The rewrite, said for a list line or a status check. */
export function rewriteNote(rewrite: Rewrite): string {
  return `rewritten: the version at ${rewrite.at.slice(0, 16).replace('T', ' ')} ${rewrite.detail}`;
}

/** One step as a run shows it: a check or a cross, its title and how many seconds it took. */
export function stepLine(step: RunStep): string {
  return `  ${step.outcome === 'ok' ? checkMark : crossMark} ${step.title.padEnd(36)} ${String(step.seconds).padStart(4)}s`;
}

/**
 * True when a job run started for `target` wrote the record: the same target, started while the run ran. The run's `created_at` and the
 * record's `startedAt` compare as ISO strings.
 */
export function wroteRecord(run: Pick<JobRun, 'created_at' | 'terminated_at'>, target: string | undefined, record: RunRecord): boolean {
  if (record.target !== target) return false;
  return record.startedAt >= (run.created_at ?? '') && (!run.terminated_at || record.startedAt <= run.terminated_at);
}

/** How a run ended, where it stopped and how long it took: `failed at "Switch machines" in 2m46s`. */
export function runOutcomeText(record: RunRecord): string {
  const seconds = record.endedAt ? Math.round((Date.parse(record.endedAt) - Date.parse(record.startedAt)) / 1000) : undefined;
  const took = seconds === undefined ? '' : ` in ${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;
  const where = record.failedStep ? ` at "${record.failedStep}"` : '';
  return `${record.outcome}${where}${took}`;
}

/** One line per run for a list: when, what (named by its release when the refs are given), how it ended, and where it stopped. */
export function runSummaryLine(record: RunRecord, refs?: readonly RemoteRef[]): string {
  const target = refs ? commitName(refs, record.target).padEnd(12) : record.target.slice(0, 10);
  return `${record.startedAt.slice(0, 16).replace('T', ' ')}  ${record.environment}  ${target}  ${runOutcomeText(record)}`;
}
