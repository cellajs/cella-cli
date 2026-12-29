// review:unreviewed

import process from 'node:process';
import { defaultBranch } from '../config/load';
import type { RuntimeConfig } from '../config/types';
import pc from '../utils/colors';
import { checkMark, divider, hyperlink, plural, writeStdout } from '../utils/display';
import { errorMessage } from '../utils/errors';
import { ensureRemote, git, gitHubRepo, revParse } from '../utils/git';
import { isAppFile, isGeneratedFile } from '../utils/repo-files';
import { printable } from '../utils/terminal-text';
import { runAlignRename } from './align-rename';
import { runAlignment } from './align-run';
import {
  type Alignment,
  alignmentsDir,
  alignmentUrl,
  formatAlignmentsLine,
  grepAlignmentTerms,
  isUpstreamOnly,
  listAlignmentIds,
  type Outcome,
  outcomeRows,
  outcomes,
  outcomeTable,
  parseAlignment,
  pendingFile,
  readAlignment,
  readAlignmentSource,
  readAlignmentsRecord,
  readPending,
  writePending,
} from './alignments';
import { isManagedFile } from './managed-files';
import type { MergeResult } from './model';
import { isUnderAnyFolder } from './protection';
import type { NextStep } from './report';
import { resolveTrunkRef } from './upgrade-branch';
import { readGenerateLead, readUpgradeLeads, referenceModules } from './upgrade-leads';
import { readStoredUpgradePoint, readUpgradePoint, readUpgradePointAtRef } from './upgrade-point';
import { defaultUpstreamRemote } from './upstream-ref';

/** How many paths or grep hits `align show` lists per block before it cuts the list short. */
const showListMax = 30;

/**
 * What `align` does: list the alignments, show one, run its codemod with the words after `--`, apply its rename table to
 * the working tree, mark some handled with their outcome, or print the outcome table for the upgrade PR.
 */
export type AlignOptions =
  | { job: 'list'; all: boolean; json: boolean }
  | { job: 'show'; id: string }
  | { job: 'show'; all: true }
  | { job: 'run'; id: string; codemodArgs: string[] }
  | { job: 'rename'; id: string; write: boolean }
  | { job: 'mark'; ids: string[]; outcome: Outcome[]; missed?: string }
  | { job: 'report' };

/** An alignment with what git tells about it, as `--json` writes it. */
interface DescribedAlignment extends Alignment {
  kind: 'codemod' | 'manual';
  open: boolean;
  url: string | null;
  /** The upstream commit that added the README, or null when git finds none. */
  commit: string | null;
  pr: number | null;
  prUrl: string | null;
  /** Ids of the other alignments that commit added. */
  sharedCommit: string[];
  /** Paths that commit changed which the app pins, ignores, or changed from upstream. */
  yourFiles: string[];
  /** Where app code uses a `grep` term: files that differ from upstream only. */
  grepHits: Array<{ file: string; line: number }>;
}

/** What the app holds against the upstream commit it upgraded to, read once per run. */
interface AppView {
  githubUrl: string | undefined;
  /** Whether the app pins or ignores a path (managed and generated files left out). */
  owns: (path: string) => boolean;
  /** Tracked paths whose working tree copy differs from the upgrade point, or that the upgrade point lacks. */
  changed: Set<string>;
  /** Paths the working tree lacks that upstream already held at the trunk's upgrade point: files the app left out earlier. */
  leftOut: Set<string>;
}

/**
 * The upstream commit the app last upgraded to, with upstream fetched once when this clone lacks
 * it; null before any upgrade. The manifest is the record, since it travels with the repository;
 * this clone's own ref stands in for a missing one.
 */
async function resolveAlignmentsRef(config: RuntimeConfig): Promise<string | null> {
  const { repoRoot } = config;
  const ref = (await readUpgradePoint(repoRoot)) ?? (await readStoredUpgradePoint(repoRoot));
  if (!ref) return null;
  const present = async () => !!(await revParse(repoRoot, `${ref}^{commit}`));
  if (await present()) return ref;
  await ensureRemote(repoRoot, defaultUpstreamRemote, config.upstreamUrl);
  await git(['fetch', defaultUpstreamRemote], repoRoot);
  if (!(await present())) throw new Error(`upstream commit ${ref.slice(0, 7)} is not reachable from '${defaultUpstreamRemote}'`);
  return ref;
}

/** Open alignments at the app's upgrade point, for a run without a merge result; null before any upgrade. */
async function readOpenAlignments(config: RuntimeConfig): Promise<AlignmentsView | null> {
  const ref = await resolveAlignmentsRef(config);
  return ref ? { ref, open: await readPending(config.repoRoot) } : null;
}

/** Alignments for the `align` step: the ref to read them at, and the ids by state. */
interface AlignmentsView {
  ref: string;
  /** Open in the app: listed by `pnpm cella align` */
  open: string[];
  /** Arriving with an upgrade a dry run previews: not open until the upgrade lands */
  arriving?: string[];
  /** Arrived with the upgrade this run made: open, and counted as such */
  arrived?: string[];
}

/** Alignment rows the `align` step lists before it points to `pnpm cella align`. */
const stepRowsMax = 5;

/** The tags the `align` step and `cella align` show: `codemod · breaking · caught by compiler · generate`. */
function alignmentTags(alignment: Alignment): string {
  return [
    alignment.codemod ? 'codemod' : 'manual',
    alignment.renames ? 'renames' : null,
    alignment.breaking ? 'breaking' : 'not breaking',
    alignment.caughtBy ? `caught by ${alignment.caughtBy}` : null,
    alignment.clientCacheBump ? 'cache bump' : null,
    alignment.generate ? 'generate' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The `align` step that closes analyze and upgrade: the alignments arriving with the upgrade (in a dry
 * run) and the open ones, by title with their kind, then the command. Without a terminal each row
 * also gets its id, for `pnpm cella align show <id>`. Undefined when there are none.
 */
export async function alignmentsStep(config: RuntimeConfig, view: AlignmentsView): Promise<NextStep | undefined> {
  const arriving = view.arriving ?? [];
  const open = view.open.filter((id) => !arriving.includes(id));
  const arrived = (view.arrived ?? []).filter((id) => open.includes(id));
  if (arriving.length === 0 && open.length === 0) return undefined;

  const line =
    arriving.length > 0
      ? `${plural(arriving.length, 'alignment')} ${arriving.length === 1 ? 'arrives' : 'arrive'} with this upgrade${open.length > 0 ? pc.dim(` · ${open.length} open`) : ''}`
      : `${plural(open.length, 'alignment')} open${arrived.length > 0 ? pc.dim(` · ${arrived.length} arrived with this upgrade`) : ''}`;

  const githubUrl = gitHubRepo(config.upstreamUrl)?.url;
  const ids = [...arriving, ...open];
  const details: string[] = [];
  for (const id of ids.slice(0, stepRowsMax)) {
    const alignment = await readAlignment(config.repoRoot, view.ref, id).catch(() => null);
    const title = hyperlink(alignment?.title ?? id, alignmentUrl(githubUrl, view.ref, id));
    details.push(`${pc.cyan('○')} ${title}${alignment ? pc.dim(` · ${alignmentTags(alignment)}`) : ''}`);
    if (!process.stdout.isTTY) details.push(pc.dim(`  id ${id}`));
  }
  if (ids.length > stepRowsMax) details.push(pc.dim(`+ ${ids.length - stepRowsMax} more`));
  details.push(`${arriving.length > 0 ? pc.dim('after the upgrade: ') : ''}pnpm cella align`);
  return { label: 'align', line, details };
}

/** Read the app's `pinned` and `ignored` entries and its differences from the upgrade point, for the derived fields. */
async function readAppView(config: RuntimeConfig, ref: string): Promise<AppView> {
  const { pinned = [], ignored = [], unrelated = [] } = config;
  // The pending list names each open alignment by id, which would match its own grep terms
  const counts = (path: string) =>
    path !== pendingFile && !isManagedFile(path) && !isGeneratedFile(path) && !isUpstreamOnly(path) && !isUnderAnyFolder(path, unrelated);
  const [out, leftOut] = await Promise.all([
    git(['diff', '--name-only', '--no-renames', '-z', ref, '--'], config.repoRoot),
    readLeftOut(config.repoRoot, ref),
  ]);
  return {
    githubUrl: gitHubRepo(config.upstreamUrl)?.url,
    owns: (path) => counts(path) && (isAppFile(path) || isUnderAnyFolder(path, [...pinned, ...ignored])),
    changed: new Set(out.split('\0').filter((path) => path && counts(path))),
    leftOut,
  };
}

/**
 * Paths upstream holds at `ref` that the working tree lacks, but those upstream added since the trunk's upgrade point.
 * Empty when the trunk records no upgrade point or this clone lacks its commit.
 */
async function readLeftOut(repoRoot: string, ref: string): Promise<Set<string>> {
  const from = await readUpgradePointAtRef(repoRoot, await resolveTrunkRef(repoRoot, defaultBranch));
  if (!from) return new Set();
  const paths = (out: string) => out.split('\0').filter(Boolean);
  const [lacking, added] = await Promise.all([
    git(['diff', '--name-only', '--no-renames', '--diff-filter=D', '-z', ref, '--'], repoRoot),
    git(['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', from, ref, '--'], repoRoot).catch(() => null),
  ]);
  if (added === null) return new Set();
  const addedSince = new Set(paths(added));
  return new Set(paths(lacking).filter((path) => !addedSince.has(path)));
}

/**
 * The paths of `files` an alignment names, for a commit it shares with others: a file its README names by path, by a
 * tail of its path or by file name, or one its grep terms hit. Its codemod roots name no file: they are folders as wide
 * as `frontend/src`.
 */
async function namedFiles(repoRoot: string, ref: string, id: string, files: string[], grepHits: Array<{ file: string }>): Promise<string[]> {
  const readme = await git(['show', `${ref}:${alignmentsDir}/${id}/README.md`], repoRoot, { ignoreErrors: true });
  // A path as the README writes it, without a link's leading `./` or a sentence's full stop
  const named = new Set((readme.match(/[\w@$.\-/]+/g) ?? []).map((token) => token.replace(/^(\.\.?\/)+|\.+$/g, '')));
  const hit = new Set(grepHits.map(({ file }) => file));
  return files.filter((path) => hit.has(path) || path.split('/').some((_, i, segments) => named.has(segments.slice(i).join('/'))));
}

/**
 * An alignment plus what git can tell about it next to its README: the upstream commit and PR that added it, the
 * files of that commit the app owns or changed (those it names when other alignments share the commit), and where app
 * code still uses the README's `grep` terms.
 */
async function describeAlignment(
  config: RuntimeConfig,
  view: AppView,
  ref: string,
  alignment: Alignment,
  open: boolean,
): Promise<DescribedAlignment> {
  const { repoRoot } = config;
  const [source, grepHits] = await Promise.all([
    readAlignmentSource(repoRoot, ref, alignment.id),
    grepAlignmentTerms(repoRoot, alignment.grep, (path) => view.changed.has(path)),
  ]);
  const pr = source?.pr ?? null;
  const ofApp = (source?.changedFiles ?? []).filter((path) => !view.leftOut.has(path) && (view.owns(path) || view.changed.has(path)));
  return {
    ...alignment,
    kind: alignment.codemod ? 'codemod' : 'manual',
    open,
    url: alignmentUrl(view.githubUrl, ref, alignment.id) ?? null,
    commit: source?.commit ?? null,
    pr,
    prUrl: pr !== null && view.githubUrl ? `${view.githubUrl}/pull/${pr}` : null,
    sharedCommit: source?.sharedCommit ?? [],
    yourFiles: source?.sharedCommit.length ? await namedFiles(repoRoot, ref, alignment.id, ofApp, grepHits) : ofApp,
    grepHits,
  };
}

/** `grep: 3 hits in 2 app files`, `grep: no app hits`, or null for an alignment without grep terms. */
function grepSummary(alignment: DescribedAlignment): string | null {
  if (alignment.grep.length === 0) return null;
  const hits = alignment.grepHits.length;
  if (hits === 0) return 'grep: no app hits';
  const files = new Set(alignment.grepHits.map((hit) => hit.file)).size;
  return `grep: ${plural(hits, 'hit')} in ${plural(files, 'app file')}`;
}

/** Print one alignment in the human list. */
function printAlignment(index: number, alignment: DescribedAlignment): void {
  const grep = grepSummary(alignment);
  console.info(`${index}. ${alignment.title}  ${pc.dim(alignmentTags(alignment))}`);
  console.info(pc.dim(`   id:      ${alignment.id}`));
  if (alignment.summary) console.info(`   ${alignment.summary}`);
  if (alignment.pr !== null) {
    console.info(pc.dim(`   added in #${alignment.pr}${alignment.prUrl ? `  ${alignment.prUrl}` : ''}`));
  }
  if (grep) console.info(pc.dim(`   ${grep}`));
  console.info(pc.dim(`   read:    pnpm cella align show ${alignment.id}`));
  if (alignment.url) console.info(pc.dim(`            ${alignment.url}`));
  if (alignment.codemod) console.info(pc.dim(`   codemod: pnpm cella align run ${alignment.id}`));
  if (alignment.renames) console.info(pc.dim(`   renames: pnpm cella align rename ${alignment.id}`));
  console.info();
}

/** Print a titled block of lines for `align show`, cut short after {@link showListMax}. */
function printShowBlock(title: string, items: string[]): void {
  if (items.length === 0) return;
  console.info(pc.dim(`${title} (${items.length}):`));
  for (const item of items.slice(0, showListMax)) console.info(pc.dim(`  ${item}`));
  if (items.length > showListMax) console.info(pc.dim(`  ... + ${items.length - showListMax} more`));
}

/**
 * `align show <id>`: the README, then what git tells about it. Read at the upgrade point, or at the
 * fetched upstream branch when the upgrade point lacks it (an alignment read before its upgrade merges).
 */
async function showAlignment(config: RuntimeConfig, ref: string, pending: string[], id: string): Promise<void> {
  const { repoRoot } = config;
  const upstreamBranch = config.upstreamRef;
  let readRef = ref;
  let alignment = await readAlignment(repoRoot, ref, id);
  if (!alignment && (await revParse(repoRoot, upstreamBranch))) {
    alignment = await readAlignment(repoRoot, upstreamBranch, id);
    readRef = upstreamBranch;
  }
  if (!alignment) throw new Error(`no alignment '${id}' at upstream ${ref.slice(0, 7)} or ${upstreamBranch}`);

  const source = await git(['show', `${readRef}:${alignmentsDir}/${id}/README.md`], repoRoot);
  const described = await describeAlignment(config, await readAppView(config, ref), readRef, alignment, pending.includes(id));

  if (readRef !== ref) console.info(pc.dim(`not at the last upgrade ${ref.slice(0, 7)}: read at ${upstreamBranch}`));
  if (described.url) console.info(pc.dim(described.url));
  console.info(source);
  console.info();
  if (described.commit) {
    const pr = described.pr !== null ? `#${described.pr} ` : '';
    console.info(pc.dim(`added in ${pr}(${described.commit.slice(0, 9)})${described.prUrl ? `  ${described.prUrl}` : ''}`));
  }
  printShowBlock('added in the same commit', described.sharedCommit);
  printShowBlock('files of that commit the app pins, ignores or changed', described.yourFiles);
  const grep = grepSummary(described);
  if (grep) console.info(pc.dim(`${grep} (${described.grep.join(', ')})`));
  printShowBlock(
    'grep hits',
    described.grepHits.map((hit) => `${hit.file}:${hit.line}`),
  );
}

/**
 * `align show --all`: every open alignment in the list's order, each as `show <id>` prints it under a line with its
 * number. One upstream no longer has says so in its place.
 */
async function showOpenAlignments(config: RuntimeConfig, ref: string, pending: string[]): Promise<void> {
  if (pending.length === 0) console.info(pc.dim('no open alignments'));
  for (const [index, id] of pending.entries()) {
    if (index > 0) console.info();
    console.info(divider);
    console.info(`${pc.bold(`alignment ${index + 1} of ${pending.length}`)}  ${id}`);
    console.info(divider);
    await showAlignment(config, ref, pending, id).catch((error: unknown) => console.info(pc.dim(errorMessage(error))));
  }
}

/** `align mark <ids…>`: move handled alignments from the pending list to the marks; a marked id takes a new outcome. */
async function markAlignments(config: RuntimeConfig, ref: string, options: Extract<AlignOptions, { job: 'mark' }>): Promise<void> {
  const { pending, marks } = await readAlignmentsRecord(config.repoRoot);
  const open = new Set(pending);
  const known = options.ids.filter((id) => open.has(id) || id in marks);
  for (const id of known) {
    open.delete(id);
    marks[id] = options.missed ? { outcome: options.outcome, missed: options.missed } : { outcome: options.outcome };
  }
  await writePending(config.repoRoot, [...open], marks);
  const unknown = options.ids.filter((id) => !known.includes(id));
  if (known.length > 0) console.info(`${checkMark} recorded ${plural(known.length, 'alignment')} as ${options.outcome.join(', ')}`);
  if (unknown.length > 0) console.info(pc.dim(`not pending, left as is: ${unknown.join(', ')}`));
  console.info(pc.dim(formatAlignmentsLine((await listAlignmentIds(config.repoRoot, ref)).length, open.size)));
}

/** `align report`: the outcome table of the pending and marked alignments, as Markdown for the upgrade PR. */
async function reportAlignments(config: RuntimeConfig, ref: string): Promise<void> {
  const githubUrl = gitHubRepo(config.upstreamUrl)?.url;
  const rows = outcomeRows(await readAlignmentsRecord(config.repoRoot), (id) => alignmentUrl(githubUrl, ref, id));
  if (rows.length === 0) console.info(pc.dim('no alignment pending or marked since the last upgrade'));
  else writeStdout(outcomeTable(rows).join('\n'));
}

/** `align`: the open alignments, or with `all` every upstream alignment, each with what git tells about it. */
async function listAlignments(config: RuntimeConfig, ref: string, pending: string[], options: { all: boolean; json: boolean }): Promise<void> {
  const { repoRoot } = config;
  const every = await listAlignmentIds(repoRoot, ref);
  const alignments = await Promise.all(
    (options.all ? every : pending).map(
      async (id) =>
        (await readAlignment(repoRoot, ref, id)) ?? {
          ...parseAlignment(id, '', []),
          title: `${id} (no longer upstream)`,
        },
    ),
  );
  const view = await readAppView(config, ref);
  const described = await Promise.all(alignments.map((alignment) => describeAlignment(config, view, ref, alignment, pending.includes(alignment.id))));

  const schemaIds = described.filter((alignment) => alignment.open && alignment.generate).map((alignment) => alignment.id);
  const [generate, upgrade] = await Promise.all([
    readGenerateLead(repoRoot, ref, schemaIds),
    readUpgradeLeads(config, ref, (path) => view.changed.has(path)),
  ]);

  if (options.json) {
    const payload = { upstreamCommit: ref, total: every.length, open: pending.length, alignments: described, generate, upgrade };
    writeStdout(JSON.stringify(payload, null, 2));
    return;
  }

  console.info(pc.dim(formatAlignmentsLine(every.length, pending.length)));
  if (described.length > 0) console.info();
  for (const [i, alignment] of described.entries()) printAlignment(i + 1, alignment);

  if (generate) {
    console.info(pc.dim(`the schema changes in ${plural(schemaIds.length, 'open alignment')}: work their code steps first, then generate once:`));
    console.info(pc.dim(`  ${generate.command}`));
    printShowBlock('then place each data.sql where its README says', generate.dataSql);
  }
  if (upgrade) {
    const commits = upgrade.referenceCommits.map((commit) => `${commit.hash} ${printable(commit.subject)}`);
    printShowBlock(`reference-module commits since ${upgrade.from.slice(0, 7)}, those without ! first`, commits);
    if (commits.length > 0) console.info(pc.dim(`  read one against the app's own modules: git show <hash> -- ${referenceModules.join(' ')}`));
    const named = upgrade.removedStillNamed.map((entry) => `${entry.name}: ${entry.hits.map((hit) => `${hit.file}:${hit.line}`).join(', ')}`);
    printShowBlock('removed upstream, still named in app files', named);
  }
  if (pending.length > 0) {
    console.info(pc.dim("work each alignment's README, check with `pnpm check`, then record what it took:"));
    console.info(pc.dim(`  pnpm cella align mark <ids...> --outcome <${outcomes.join('|')}>[,...] [--missed "<what the README left out>"]`));
    console.info(pc.dim('  pnpm cella align report  # the outcome table for the upgrade PR'));
  }
}

/**
 * Run the align command: the upstream alignments this app has not handled yet, read at the upstream
 * commit the app last upgraded to. The upgrade already fetched that commit: the command works offline
 * after an upgrade and while a conflicted upgrade is still open. Each alignment also gets a GitHub
 * permalink for readers without the upstream remote. Nothing here blocks: the list is information to
 * act on. Before any upgrade a list is empty (its `--json` payload too), and a job that names an
 * alignment exits 1, since there is none to name.
 */
export async function runAlign(config: RuntimeConfig, options: AlignOptions): Promise<number> {
  // The template applies a table of its own working tree, where no upgrade is recorded
  if (options.job === 'rename') return runAlignRename(config, options.id, options.write);
  const ref = await resolveAlignmentsRef(config);
  if (!ref) {
    console.info(pc.dim('no upgrade recorded yet: alignments start with the first `pnpm cella upgrade`.'));
    if (options.job !== 'list') return 1;
    if (options.json) writeStdout(JSON.stringify({ upstreamCommit: null, total: 0, open: 0, alignments: [] }, null, 2));
    return 0;
  }

  if (options.job === 'run') return runAlignment(config.repoRoot, ref, options.id, options.codemodArgs);
  const pending = await readPending(config.repoRoot);
  if (options.job === 'mark') await markAlignments(config, ref, options);
  else if (options.job === 'report') await reportAlignments(config, ref);
  else if (options.job === 'show') {
    if ('all' in options) await showOpenAlignments(config, ref, pending);
    else await showAlignment(config, ref, pending, options.id);
  } else await listAlignments(config, ref, pending, options);
  return 0;
}

/**
 * The `align` step after an upgrade run: from the merge result when this run merged, otherwise from
 * the app's upgrade point and pending list.
 */
export async function upgradeAlignmentsStep(config: RuntimeConfig, run?: MergeResult): Promise<NextStep | undefined> {
  if (run?.alignments && run.upstreamCommit) {
    const { open, arrived } = run.alignments;
    return alignmentsStep(config, { ref: run.upstreamCommit.hash, open, arrived });
  }
  const view = await readOpenAlignments(config);
  return view ? alignmentsStep(config, view) : undefined;
}
