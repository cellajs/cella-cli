// review:unreviewed

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RuntimeConfig } from '../config/types';
import { plural, printStep, warningMark } from '../utils/display';
import { git, gitWithInput } from '../utils/git';
import { alignmentsDir, arrivedAlignmentIds, renamesFile } from './alignments';
import type { UpstreamContext } from './model';
import {
  checkRenameTable,
  decodeText,
  isRenameExempt,
  type JoinedName,
  planRenames,
  type RenameInput,
  type RenamePlan,
  type RenameTable,
  renamePath,
} from './renames';

/** The trailer of the commit that applies an upgrade's word renames to the app, listing the alignment ids. */
const renamesTrailer = 'Cella-Renames';

/** A rename table with the alignment that ships it. */
interface AlignmentRenames {
  id: string;
  table: RenameTable;
}

/** An upgrade run with the word renames applied to both sides of its merge. */
export interface RenamedRun {
  /** The run's config, its `pinned` and `ignored` entries moved where the renames moved their paths */
  config: RuntimeConfig;
  /** Upstream with the renamed upgrade point as `mergeBase` and `mergeRef`, and `renamePath` set */
  upstream: UpstreamContext;
  /** The commit holding the app with the renames applied, a child of HEAD; HEAD itself when they change nothing in the app */
  app: string;
  /** The alignments whose tables apply, oldest first */
  ids: string[];
  /** App files whose text the renames change, and app files they move */
  changed: number;
  moved: number;
  /** Names a rename joined to a name the app file already held, in files the app added (first) or changed */
  joined: JoinedName[];
  /** The app's changed table files the renamed upgrade point does not hold */
  ownTableFiles: string[];
}

/**
 * The rename tables of the alignments upstream added between `from` and `to`, read at `to`, oldest first. A table that
 * fails its check is left out with a warning: the upgrade then merges its words as any other change.
 */
async function readRenameTables(repoRoot: string, from: string, to: string): Promise<AlignmentRenames[]> {
  const found: AlignmentRenames[] = [];
  for (const id of await arrivedAlignmentIds(repoRoot, from, to)) {
    const source = await git(['show', `${to}:${alignmentsDir}/${id}/${renamesFile}`], repoRoot, { ignoreErrors: true });
    if (!source) continue;
    const { table, errors } = checkRenameTable(source);
    if (table) found.push({ id, table });
    else printStep('renames', `alignment ${id}: its ${renamesFile} is left out\n${errors.join('\n')}`, warningMark);
  }
  return found;
}

/** The mode of a submodule entry, which keeps its path. */
const submoduleMode = '160000';

/** One entry of a tree as `ls-tree -r` lists it. */
interface TreeEntry {
  mode: string;
  sha: string;
  path: string;
}

async function listTree(repoRoot: string, treeish: string): Promise<TreeEntry[]> {
  const out = await gitWithInput(['ls-tree', '-r', '-z', '--full-tree', treeish], repoRoot, '');
  return out
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      const [mode, , sha] = line.slice(0, tab).split(' ');
      return { mode, sha, path: line.slice(tab + 1) };
    });
}

/** Whether a git command ended with exit code 1, which `git grep` gives for no match. */
const exitedWithOne = (error: unknown) => error instanceof Error && 'code' in error && error.code === 1;

/**
 * The paths of the text files at `treeish` that hold any of `terms`, in any letter case.
 * @throws when `git grep` fails, not when it finds no match
 */
async function grepTree(repoRoot: string, treeish: string, terms: string[]): Promise<Set<string>> {
  if (terms.length === 0) return new Set();
  const args = ['grep', '-l', '-z', '-I', '-i', '-F', ...terms.flatMap((term) => ['-e', term]), treeish];
  const out = await gitWithInput(args, repoRoot, '').catch((error: unknown) => {
    if (exitedWithOne(error)) return Buffer.alloc(0);
    throw error;
  });
  const prefix = `${treeish}:`;
  return new Set(
    out
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
      .map((name) => name.slice(prefix.length)),
  );
}

/** Blobs per `cat-file --batch` call, which keeps each output below the git helper's buffer limit. */
const blobsPerRead = 200;

/** The bytes of each blob, read with `cat-file --batch`. */
async function readBlobs(repoRoot: string, shas: string[]): Promise<Map<string, Buffer>> {
  const blobs = new Map<string, Buffer>();
  for (let first = 0; first < shas.length; first += blobsPerRead) {
    const batch = shas.slice(first, first + blobsPerRead);
    const out = await gitWithInput(['cat-file', '--batch'], repoRoot, `${batch.join('\n')}\n`);
    let at = 0;
    while (at < out.length) {
      const lineEnd = out.indexOf(10, at);
      const [sha, , size] = out.subarray(at, lineEnd).toString('utf8').split(' ');
      const start = lineEnd + 1;
      blobs.set(sha, out.subarray(start, start + Number(size)));
      at = start + Number(size) + 1;
    }
  }
  return blobs;
}

/** Write each text as a blob, in one `hash-object` call; returns their ids in order. */
async function writeBlobs(repoRoot: string, folder: string, texts: string[]): Promise<string[]> {
  if (texts.length === 0) return [];
  const paths = texts.map((_, index) => join(folder, `blob-${index}`));
  await Promise.all(texts.map((text, index) => writeFile(paths[index], text)));
  const out = await gitWithInput(['hash-object', '-w', '--no-filters', '--stdin-paths'], repoRoot, `${paths.join('\n')}\n`);
  return out.toString('utf8').split('\n').filter(Boolean);
}

/** A tree the tables were applied to, with how many files changed text and how many moved, and what to read by hand. */
interface RenamedTree extends Pick<RenamePlan, 'joined' | 'tableFiles'> {
  tree: string;
  changed: number;
  moved: number;
}

/**
 * Apply `tables` to the tree at `treeish`, as git objects alone: the working tree and the index stay as they are. A
 * symlink moves like a file and keeps its target; a submodule keeps its name; only text files that may hold a term are
 * read.
 * @throws when the tables map two paths to one or out of the repository ({@link planRenames}), or the renamed tree holds
 * another number of entries
 */
export async function renameTree(repoRoot: string, treeish: string, tables: RenameTable[]): Promise<RenamedTree> {
  const tree = await git(['rev-parse', `${treeish}^{tree}`], repoRoot);
  const terms = tables.flatMap((table) => [...table.words.map(([source]) => source), ...Object.keys(table.tokens)]);
  const [entries, holders] = await Promise.all([listTree(repoRoot, tree), grepTree(repoRoot, tree, terms)]);
  const isFile = (entry: TreeEntry) => entry.mode === '100644' || entry.mode === '100755';
  const read = entries.filter((entry) => isFile(entry) && holders.has(entry.path) && !isRenameExempt(entry.path));
  const blobs = await readBlobs(
    repoRoot,
    read.map((entry) => entry.sha),
  );
  const readPaths = new Set(read.map((entry) => entry.path));
  const inputs = entries.map((entry): RenameInput => {
    const bytes = readPaths.has(entry.path) ? blobs.get(entry.sha) : undefined;
    return { path: entry.path, text: bytes && decodeText(bytes), fixed: entry.mode === submoduleMode };
  });
  const plan = planRenames(tables, inputs);
  const { joined, tableFiles } = plan;
  if (plan.texts.size === 0 && plan.moves.length === 0) return { tree, changed: 0, moved: 0, joined, tableFiles };

  const folder = await mkdtemp(join(tmpdir(), 'cella-renames-'));
  try {
    const rewritten = [...plan.texts];
    const ids = await writeBlobs(
      repoRoot,
      folder,
      rewritten.map(([, text]) => text),
    );
    const blobByPath = new Map(rewritten.map(([path], index) => [path, ids[index]]));
    const targetByPath = new Map(plan.moves);
    const changed = entries.filter((entry) => blobByPath.has(entry.path) || targetByPath.has(entry.path));
    // Every moved path leaves the index before any entry arrives: a move may arrive where another one left
    const lines = [
      ...changed.filter((entry) => targetByPath.has(entry.path)).map((entry) => `0 ${'0'.repeat(entry.sha.length)}\t${entry.path}`),
      ...changed.map((entry) => `${entry.mode} ${blobByPath.get(entry.path) ?? entry.sha}\t${targetByPath.get(entry.path) ?? entry.path}`),
    ];
    const env = { GIT_INDEX_FILE: join(folder, 'index') };
    await git(['read-tree', tree], repoRoot, { env });
    await gitWithInput(['update-index', '-z', '--index-info'], repoRoot, `${lines.join('\0')}\0`, env);
    const renamed = await git(['write-tree'], repoRoot, { env });
    // update-index drops an entry whose path git does not take, after the line that removed its old path
    const count = (await listTree(repoRoot, renamed)).length;
    if (count !== entries.length)
      throw new Error(`the word renames left ${count} of the ${entries.length} entries of ${treeish}: nothing was committed`);
    return { tree: renamed, changed: plan.texts.size, moved: plan.moves.length, joined, tableFiles };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** The commit message of the app commit that applies the renames: Conventional Commits, with a trailer listing the ids. */
function renamesMessage(ids: string[]): string {
  const subject = `refactor: apply the word renames of ${ids.length === 1 ? 'alignment' : 'alignments'} ${ids.join(', ')}`;
  const body = 'cella upgrade renamed these words in the app before it merged upstream, which renamed them too.';
  return `${subject}\n\n${body}\n\n${renamesTrailer}: ${ids.join(', ')}\n`;
}

/** A commit of `tree` on `parent`, or `parent` itself when the tree is its own. */
async function commitTree(repoRoot: string, parent: string, tree: string, message: string): Promise<string> {
  if ((await git(['rev-parse', `${parent}^{tree}`], repoRoot)) === tree) return parent;
  return git(['commit-tree', tree, '-p', parent, '-m', message], repoRoot);
}

/**
 * Apply the rename tables of the alignments the upgrade brings to both sides of its merge, as commits no ref holds yet:
 * the upgrade point (and, under `--unpinned`, git's own merge base) renamed, and the app at HEAD renamed. A file the app
 * never edited is then the same on both, and upstream differs from the renamed upgrade point only where a person
 * changed a line beyond the table: the renames merge without a conflict. Undefined when no table arrives or the tables
 * change nothing.
 * @throws when the tables map two app paths to one ({@link planRenames})
 */
export async function prepareRenamedRun(config: RuntimeConfig, upstream: UpstreamContext): Promise<RenamedRun | undefined> {
  const { repoRoot } = config;
  const found = await readRenameTables(repoRoot, upstream.mergeRef, upstream.ref);
  if (found.length === 0) return undefined;
  const ids = found.map(({ id }) => id);
  const tables = found.map(({ table }) => table);

  const bases = new Map<string, Promise<string>>();
  const renamedBase = (ref: string) => {
    const known = bases.get(ref);
    if (known) return known;
    const made = renameTree(repoRoot, ref, tables).then(({ tree }) =>
      commitTree(repoRoot, ref, tree, `cella upgrade: ${ref.slice(0, 9)} with the word renames of ${ids.join(', ')}`),
    );
    bases.set(ref, made);
    return made;
  };
  const [mergeBase, mergeRef, app] = await Promise.all([
    renamedBase(upstream.mergeBase),
    renamedBase(upstream.mergeRef),
    renameTree(repoRoot, 'HEAD', tables),
  ]);
  const head = await git(['rev-parse', 'HEAD'], repoRoot);
  const appCommit = await commitTree(repoRoot, head, app.tree, renamesMessage(ids));
  if (mergeRef === upstream.mergeRef && appCommit === head) return undefined;

  const movePath = (path: string) => tables.reduce((moved, table) => renamePath(table, moved), path);
  return {
    config: { ...config, pinned: config.pinned?.map(movePath), ignored: config.ignored?.map(movePath) },
    upstream: { ...upstream, mergeBase, mergeRef, renamePath: movePath },
    app: appCommit === head ? 'HEAD' : appCommit,
    ids,
    changed: app.changed,
    moved: app.moved,
    ...(await appChecks(repoRoot, app, mergeBase)),
  };
}

/**
 * The checks of the renamed app that concern the app: joined names in files it added or changed, the added ones first
 * and each group by path, and the table files it added. Both trees hold the renamed paths, so a file whose blob equals
 * the renamed upgrade point's is one the app never changed, where the template's own sweep made the same join.
 */
async function appChecks(repoRoot: string, app: RenamedTree, base: string): Promise<Pick<RenamedRun, 'joined' | 'ownTableFiles'>> {
  if (app.joined.length === 0 && app.tableFiles.length === 0) return { joined: [], ownTableFiles: [] };
  const [appBlobs, baseBlobs] = await Promise.all(
    [app.tree, base].map(async (tree) => new Map((await listTree(repoRoot, tree)).map((entry) => [entry.path, entry.sha]))),
  );
  const joined = app.joined
    .filter(({ path }) => appBlobs.get(path) !== baseBlobs.get(path))
    .sort((a, b) => Number(baseBlobs.has(a.path)) - Number(baseBlobs.has(b.path)) || a.path.localeCompare(b.path));
  return { joined, ownTableFiles: app.tableFiles.filter((path) => !baseBlobs.has(path)) };
}

/** How many pairs or paths a rename check lists before it cuts the list short. */
const checkedMax = 20;

/** A heading and the lines a person reads under it. */
export interface RenameCheck {
  heading: string;
  lines: string[];
}

/**
 * What a person reads by hand after the renames: the names a rename joined, and the table files it changed, whose
 * stored names the database keeps. An upgrade lists what concerns the app ({@link appChecks}), `align rename` all.
 */
export function renameChecks(joined: JoinedName[], tableFiles: string[], appOwned: boolean): RenameCheck[] {
  const checks: RenameCheck[] = [];
  const add = (heading: string, items: string[]) => {
    if (items.length === 0) return;
    const cut = items.length > checkedMax ? [`and ${items.length - checkedMax} more`] : [];
    checks.push({ heading, lines: [...items.slice(0, checkedMax), ...cut] });
  };
  const count = (amount: number, noun: string) => (appOwned ? `${amount} of the app's ${noun}s` : plural(amount, noun));
  add(
    `${count(new Set(joined.map(({ path }) => path)).size, 'file')} where a rename joined two names: read each, the two may now be one variable`,
    joined.map(({ path, from, to }) => `${path}: ${from} → ${to}`),
  );
  add(
    `${count(tableFiles.length, 'table file')} changed: a renamed column, value, index or check needs a migration hint and an UPDATE of stored rows, or the old name back`,
    tableFiles,
  );
  return checks;
}

/** The step lines of a renamed run: what the renames change in the app, which alignments list them, and what to read. */
export function renamesDetail(run: RenamedRun): string {
  const what = run.app === 'HEAD' ? 'nothing in the app' : `${plural(run.changed, 'app file')} changed, ${run.moved} moved`;
  const checks = renameChecks(run.joined, run.ownTableFiles, true).flatMap(({ heading, lines }) => [heading, ...lines.map((line) => `  ${line}`)]);
  return [`${what}: the word renames of ${run.ids.join(', ')} apply to both sides before the merge`, ...checks].join('\n');
}

/** Move the upgrade branch to the renamed app commit, working tree and index along, so the merge runs on it. */
export async function commitRenamedApp(repoRoot: string, run: RenamedRun): Promise<void> {
  if (run.app !== 'HEAD') await git(['reset', '-q', '--keep', run.app], repoRoot);
}

/** The commit a staged upgrade started from: HEAD's parent when HEAD applies an upgrade's word renames, else HEAD. */
export async function readUpgradeStart(repoRoot: string): Promise<string> {
  const message = await git(['log', '-1', '--format=%B', 'HEAD'], repoRoot, { ignoreErrors: true });
  return new RegExp(`^${renamesTrailer}: `, 'm').test(message) ? 'HEAD^' : 'HEAD';
}
