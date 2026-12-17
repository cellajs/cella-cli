// review:unreviewed

import { escaped, menuSelect, rule } from '../../../utils/menu';
import { printable } from '../../../utils/terminal-text';
import { bootDiagOn, failedDiagnosticsLines } from '../../lib/deploy/boot-diag';
import {
  type BootDiagnosticsReader,
  bootDiagnosticsPrefix,
  bootFailed,
  bucketBootDiagnosticsReader,
  diagnosticsExcerpt,
  releaseDiagnostics,
  serviceDiagnosticsKeys,
} from '../../lib/deploy/boot-diagnostics';
import { classifyRun, scalewayStatus } from '../../lib/deploy/failure-class';
import { commitRefs } from '../../lib/deploy/git-remote';
import { findMainJob } from '../../lib/deploy/main-job';
import { type Growth, type RunRecord, rewriteNote, runSummaryLine, stepLine, wroteRecord } from '../../lib/deploy/run-record';
import type { RunStore } from '../../lib/deploy/run-store';
import { commitName, type RemoteRef } from '../../lib/deploy/target';
import { machineRoles } from '../../lib/machine-roles';
import { deriveInfra } from '../../lib/naming';
import { resolveOperatorIdentity } from '../../lib/scaleway/operator-identity';
import { makeS3Client, projectAccessKey } from '../../lib/scaleway/s3-client';
import {
  isScheduledRun,
  type JobDefinitionFacts,
  type JobRun,
  lastScheduledRun,
  listJobRuns,
  readJobDefinition,
  runEnded,
} from '../../lib/scaleway/serverless-jobs';
import { type LockInfo, leaseHeldByRun, lockKey, peekLock } from '../../lib/stack/control-store';
import { runOverrides } from '../../lib/status/providers/runs';
import { getFlag } from '../../lib/utils/args';
import { crossMark, pc, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { backChoice } from '../menu';
import { PromptBack } from '../prompts/back';
import { asksPerson, endAction, type InfraContext, pointTo } from '../shared';

const listLength = 10;
const logTail = 40;

/**
 * The machines' boot diagnostics a failed switch's record names: a failed boot's error and the end of its log, missing ones said plainly
 * unless a 5xx of Scaleway's API failed the run, which left that machine unmade.
 */
async function bootLines(record: RunRecord, store: RunStore): Promise<string[]> {
  const lines: string[] = [];
  for (const entry of record.boot ?? []) {
    if (!entry.key) {
      if (scalewayStatus(record.error) === undefined) {
        lines.push(
          '',
          `  ${warningMark} ${entry.service}: no boot diagnostics of this release: its agent never finished (its serial console says more)`,
        );
      }
      continue;
    }
    if (!entry.failed) continue;
    lines.push('', ...(await failedDiagnosticsLines(store, { ...entry, key: entry.key })));
  }
  return lines;
}

/** A record or a log whose versions stopped growing: what is shown is the newest version before that. */
function rewriteLines(what: string, growth: Growth<unknown> | undefined): string[] {
  return growth?.rewrite ? [`  ${warningMark} ${what} ${rewriteNote(growth.rewrite)}; shown as it stood before`] : [];
}

/**
 * One run in full: how it ended and, for a run that did not deploy, whose side that is on, its steps with their durations, a failed
 * machine's boot diagnostics, and the end of its log, each read by its first version.
 */
async function runDetailLines(reading: Growth<RunRecord>, store: RunStore, refs?: readonly RemoteRef[]): Promise<string[]> {
  const record = reading.newest;
  const log = await store.readLog(record.run);
  const sentence = ['running', 'deployed', 'unchanged'].includes(record.outcome) ? undefined : classifyRun(record).sentence;
  return [
    `${pc.bold(refs ? commitName(refs, record.target) : record.target.slice(0, 10))} ${pc.dim(`(${record.target.slice(0, 10)}, run ${record.run})`)} to ${record.environment}, ${record.outcome}${record.failedStep ? ` at "${record.failedStep}"` : ''}`,
    ...(sentence ? [`  ${sentence}`] : []),
    ...rewriteLines('the record was', reading),
    ...record.steps.map(stepLine),
    ...(record.error && record.error !== sentence ? ['', `  ${record.error}`] : []),
    ...(await bootLines(record, store)),
    ...(log
      ? [
          '',
          pc.dim(`  The end of its log (${logTail} lines):`),
          ...rewriteLines('the log was', log),
          ...log.newest
            .trimEnd()
            .split('\n')
            .slice(-logTail)
            .map((line) => `  ${line}`),
        ]
      : []),
  ];
}

/**
 * A run started by hand that left no record, by Scaleway's state, exit code and message: one that runs still, or one that ended before the
 * engine could write its record.
 */
function runWithoutRecordLine(run: JobRun, environment: string): string {
  const sha = run.environment_variables?.TARGET_SHA?.slice(0, 10) ?? '?';
  const when = (run.created_at ?? '').slice(0, 16).replace('T', ' ');
  if (!runEnded(run)) return `${when}  ${environment}  ${sha}  ${run.state}, no record yet`;
  const code = run.exit_code ? ` (exit ${run.exit_code})` : '';
  return `${when}  ${environment}  ${sha}  ${run.state}${code}, no record${run.error_message ? `: ${run.error_message.replace(/\s+/g, ' ').slice(0, 100)}` : ''}`;
}

/** A record that says running while no deploy holds the lease under its run: its deploy died, or the job's time limit ended it. */
function interrupted(record: RunRecord, lock: LockInfo | undefined): string {
  return record.outcome === 'running' && !leaseHeldByRun(lock, record.run)
    ? `  ${warningMark} interrupted: no deploy holds the lease under this run`
    : '';
}

/** A run started with values or a command of its own, which no start of the engine sets: flagged, as only a key holder's start does it. */
function ownValues(run: JobRun | undefined, definition: JobDefinitionFacts | undefined): string {
  const own = run && definition ? runOverrides(run, definition) : [];
  return own.length > 0 ? `  ${warningMark} started with its own values: ${own.join(', ')}` : '';
}

/** When the last scheduled run that did not fail started, as the sentence above the list says it. */
function scheduleSentence(jobRuns: readonly JobRun[], now: number): string {
  const last = lastScheduledRun(jobRuns);
  if (!last?.created_at) return `scheduled runs: none among the main job's newest runs; ${pointTo('apply')} writes the schedule`;
  return `scheduled runs: last ${Math.floor((now - Date.parse(last.created_at)) / 60_000)} min ago`;
}

/**
 * List the last runs and show one: the newest record, or the one picked when a person is at the prompt. A record is read by its first
 * version, one whose versions stopped growing is flagged as rewritten, and one left running without the lease as interrupted. A run started
 * by hand that left no record is listed beside the records, so a deploy is never missing from the list; a scheduled run that started nothing
 * left none, and one sentence above the list says when the last one ran. With the main job's definition, a run of the newest page started
 * with values or a command of its own is listed and flagged.
 */
export async function showRuns(
  store: RunStore,
  opts: {
    pick: boolean;
    jobRuns: readonly JobRun[];
    /** The main job's definition: undefined when it could not be read. */
    definition: JobDefinitionFacts | undefined;
    environment: string;
    /** The environment's lease, which tells a record that runs from one that was interrupted. */
    lock?: LockInfo;
    /** The repository's tags and heads, which name each run's target. */
    refs?: readonly RemoteRef[];
  },
): Promise<void> {
  const readings = (await Promise.all((await store.listRuns(listLength)).map((run) => store.readRecord(run)))).filter(
    (reading): reading is Growth<RunRecord> => Boolean(reading),
  );
  const records = readings.map((reading) => reading.newest);
  const { jobRuns } = opts;
  if (opts.definition) console.info(scheduleSentence(jobRuns, Date.now()));
  // A full list's oldest record bounds the job runs: an older run's record is past the list, not missing.
  const since = records.length === listLength ? (records.at(-1)?.startedAt ?? '') : '';
  const unrecorded = jobRuns.filter(
    (run) =>
      (!isScheduledRun(run) &&
        (run.created_at ?? '') >= since &&
        !records.some((record) => wroteRecord(run, run.environment_variables?.TARGET_SHA, record))) ||
      ownValues(run, opts.definition) !== '',
  );
  const rows: Array<{ at: string; line: string; reading?: Growth<RunRecord> }> = [
    ...readings.map((reading) => {
      const { newest: record, rewrite } = reading;
      const rewritten = rewrite ? `  ${warningMark} ${rewriteNote(rewrite)}` : '';
      return { at: record.startedAt, line: `${runSummaryLine(record, opts.refs)}${rewritten}${interrupted(record, opts.lock)}`, reading };
    }),
    ...unrecorded.map((run) => ({
      at: run.created_at ?? '',
      line: `${runWithoutRecordLine(run, opts.environment)}${ownValues(run, opts.definition)}`,
    })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, listLength);
  if (rows.length === 0) return console.info('No run has left a record yet.');
  const [newest] = readings;
  // The picker is the list: a run without a record stays in it, not selectable, its line saying why.
  const pick = opts.pick && rows.some((row) => row.reading);
  if (!pick) for (const row of rows) console.info(`  ${row.line}`);
  if (!newest) return;
  let chosen = newest;
  if (pick) {
    const picked = await menuSelect({
      message: 'Show which run?',
      items: [
        ...rows.map((row, index) =>
          row.reading ? { name: row.line, value: row.reading.newest.run } : { name: row.line, value: `unrecorded-${index}`, disabled: ' ' },
        ),
        rule,
        { name: '← Back', value: backChoice, description: 'Return to the menu.' },
      ],
      default: newest.newest.run,
    });
    if (picked === escaped || picked === backChoice) throw new PromptBack();
    chosen = readings.find((reading) => reading.newest.run === picked) ?? newest;
  }
  console.info('');
  for (const line of await runDetailLines(chosen, store, opts.refs)) console.info(line);
}

/**
 * The machines' boot diagnostics, beside the runs: with `sha`, those of each service of that release and the builder's report; without,
 * each service's newest, a boot outside any run included.
 */
async function showMachines(reader: BootDiagnosticsReader, services: readonly string[], opts: { sha?: string }): Promise<void> {
  const print = (...lines: string[]) => console.info(lines.join('\n'));
  if (opts.sha) {
    for (const found of await releaseDiagnostics(reader, services, opts.sha)) {
      if (!found.diagnostics) {
        print(
          `${warningMark} ${found.service}: no boot diagnostics of ${opts.sha.slice(0, 10)}: its agent has not finished (its serial console says more)`,
        );
        continue;
      }
      print(
        '',
        pc.bold(`${found.service} (${bootDiagnosticsPrefix}${found.diagnostics.key})${found.diagnostics.failed ? ': boot failed' : ''}`),
        printable(found.diagnostics.body),
      );
    }
    const keys = await reader.list();
    const builder = (name: string) => keys.find((key) => key.startsWith('builder/') && key.endsWith(`/${name}`) && key.includes(opts.sha ?? ''));
    for (const name of ['result', 'log']) {
      const key = builder(name);
      if (key) print('', pc.bold(`builder (${bootDiagnosticsPrefix}${key})`), printable(await reader.read(key)));
    }
    return;
  }
  const keys = await reader.list();
  for (const service of services) {
    const [newest] = serviceDiagnosticsKeys(keys, service);
    if (!newest) {
      print(`${warningMark} ${service}: no boot diagnostics were ever uploaded`);
      continue;
    }
    const body = await reader.read(newest);
    print('', pc.bold(`${service} (${bootDiagnosticsPrefix}${newest})${bootFailed(body) ? ': boot failed' : ''}`), ...diagnosticsExcerpt(body));
  }
}

/**
 * The environment's runs, on the observer key: what was deployed when, how it ended and where it stopped, read from the records each deploy
 * writes to the diagnostics bucket, beside the main job's runs that left none. With `--machines` it shows each service's newest
 * boot diagnostics, and with `--sha <sha>` those of every machine of that release with the builder's report. Reads only.
 */
export async function runRuns(context: InfraContext): Promise<void> {
  const { observer } = resolveOperatorIdentity();
  if (!observer) {
    console.error(`${crossMark} "logs" reads with the observer key, and this machine has none: ${pointTo('identities')} puts one here.`);
    return endAction(1);
  }
  const { naming, region } = deriveInfra(context.appConfig);
  const sha = getFlag(process.argv, '--sha');
  if (sha !== undefined && !/^[0-9a-f]{7,40}$/.test(sha)) {
    console.error(`${crossMark} --sha takes a git SHA of 7 to 40 hex characters, got '${sha}'`);
    return endAction(1);
  }
  if (sha || process.argv.includes('--machines')) {
    const services = machineRoles(context.appConfig).map((role) => role.role);
    const s3 = await makeS3Client(context.appConfig.s3.region, projectAccessKey(observer.accessKey, context.projectId), observer.secretKey);
    return showMachines(bucketBootDiagnosticsReader(s3, naming.bootDiagBucket), services, { sha });
  }
  const read = async (): Promise<{ jobRuns: JobRun[]; definition?: JobDefinitionFacts }> => {
    const definitionId = await findMainJob(context, observer);
    if (!definitionId) return { jobRuns: [] };
    const [jobRuns, definition] = await Promise.all([
      listJobRuns(observer, { region, projectId: context.projectId, definitionId }),
      readJobDefinition(observer, { region, definitionId }),
    ]);
    return { jobRuns, definition };
  };
  const [{ jobRuns, definition }, refs] = await Promise.all([
    read().catch((error): Awaited<ReturnType<typeof read>> => {
      console.warn(`${warningMark} The main job's runs could not be read (${errorMessage(error)}): only runs with a record are listed.`);
      return { jobRuns: [] };
    }),
    commitRefs(),
  ]);
  const { store, control, bucket } = await bootDiagOn(context, observer);
  const lock = await peekLock(control, bucket, lockKey(context.environment)).catch(() => undefined);
  console.info(pc.dim(`\nDeploys of ${context.environment}, newest first:\n`));
  await showRuns(store, {
    pick: asksPerson(),
    jobRuns,
    definition,
    environment: context.environment,
    lock,
    refs,
  });
}
