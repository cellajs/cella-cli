// review:unreviewed

import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { RuntimeConfig } from '../config/types';
import pc from '../utils/colors';
import { checkMark, plural } from '../utils/display';
import { git, requireRealFolder, revParse } from '../utils/git';
import { alignmentsDir, renamesFile } from './alignments';
import { isUnderAnyFolder } from './protection';
import { decodeText, isRepositoryPath, parseRenameTable, planRenames, type RenameInput, type RenamePlan, type RenameTable } from './renames';
import { readStoredUpgradePoint, readUpgradePoint } from './upgrade-point';
import { renameChecks } from './upgrade-renames';

/** How many changed or moved paths `align rename` lists before it cuts the list short. */
const listedMax = 20;

/**
 * An alignment's rename table and where it was read: the working tree when the folder is there (the template making its
 * own sweep), else the upgrade point the app last upgraded to, else the fetched upstream branch.
 * @throws when none of them holds the alignment's table
 */
async function readTable(config: RuntimeConfig, id: string): Promise<{ table: RenameTable; from: string }> {
  const { repoRoot } = config;
  const relative = `${alignmentsDir}/${id}/${renamesFile}`;
  if (existsSync(join(repoRoot, relative)))
    return { table: parseRenameTable(await readFile(join(repoRoot, relative), 'utf8')), from: 'the working tree' };

  const upgradePoint = (await readUpgradePoint(repoRoot)) ?? (await readStoredUpgradePoint(repoRoot));
  for (const ref of [upgradePoint, config.upstreamRef]) {
    if (!ref || !(await revParse(repoRoot, `${ref}^{commit}`))) continue;
    const source = await git(['show', `${ref}:${relative}`], repoRoot, { ignoreErrors: true });
    if (source) return { table: parseRenameTable(source), from: ref === upgradePoint ? `upstream ${ref.slice(0, 9)}` : ref };
  }
  throw new Error(`no ${relative} in the working tree, at the last upgrade or at ${config.upstreamRef}`);
}

/**
 * The tracked files of the working tree as the tables read them: a symlink moves and keeps its target, a binary its
 * bytes, and a file under `unrelated` stays as it is.
 */
async function readWorkingTree(repoRoot: string, unrelated: string[]): Promise<RenameInput[]> {
  const paths = [...new Set((await git(['ls-files', '-z'], repoRoot)).split('\0').filter(Boolean))];
  const inputs: RenameInput[] = [];
  for (const path of paths) {
    const entry = await lstat(join(repoRoot, path)).catch(() => null);
    // A tracked file deleted in the working tree, or a submodule
    if (!entry || entry.isDirectory()) continue;
    if (isUnderAnyFolder(path, unrelated)) inputs.push({ path, fixed: true });
    else if (!entry.isFile()) inputs.push({ path });
    else inputs.push({ path, text: decodeText(await readFile(join(repoRoot, path))) });
  }
  return inputs;
}

/** Remove `folder` and the folders above it while they are empty, up to the repository root. */
async function removeEmptyFolders(repoRoot: string, folder: string): Promise<void> {
  for (let at = folder; at !== '.' && at !== ''; at = dirname(at)) {
    const full = join(repoRoot, at);
    if ((await readdir(full).catch(() => ['?'])).length > 0) return;
    await rmdir(full);
  }
}

/**
 * Write a plan to the working tree: each new text at its old path, then each move, old folders left empty removed.
 * @throws before any write, when a path is one no repository file may have (under `.git`), a move would overwrite a file
 * no move takes away or a path runs through a symlinked folder
 */
async function writePlan(repoRoot: string, plan: RenamePlan): Promise<void> {
  const outside = [...plan.texts.keys(), ...plan.moves.flat()].filter((path) => !isRepositoryPath(path));
  if (outside.length > 0) throw new Error(`no rename writes ${outside.join(', ')}: a repository file never sits there`);
  const leaving = new Set(plan.moves.map(([from]) => from));
  for (const [, to] of plan.moves) {
    if (existsSync(join(repoRoot, to)) && !leaving.has(to))
      throw new Error(`a move would overwrite ${to}, which is not tracked: move or remove it, then rerun`);
  }
  for (const path of [...plan.texts.keys(), ...plan.moves.flat()]) await requireRealFolder(repoRoot, path);
  for (const [path, text] of plan.texts) await writeFile(join(repoRoot, path), text);
  for (const [from, to] of plan.moves) {
    await mkdir(dirname(join(repoRoot, to)), { recursive: true });
    await rename(join(repoRoot, from), join(repoRoot, to));
  }
  for (const [from] of plan.moves) await removeEmptyFolders(repoRoot, dirname(from));
}

/** Print up to {@link listedMax} lines, then how many more there are. */
function printList(lines: string[]): void {
  for (const line of lines.slice(0, listedMax)) console.info(pc.dim(`    ${line}`));
  if (lines.length > listedMax) console.info(pc.dim(`    ... + ${lines.length - listedMax} more`));
}

/**
 * `align rename <id>`: apply one alignment's rename table to the tracked files of the working tree, the engine an
 * upgrade applies to both sides of its merge. Report-only unless `write`; nothing is staged.
 * @throws when no table is found, or when the table maps two paths to one ({@link planRenames})
 */
export async function runAlignRename(config: RuntimeConfig, id: string, write: boolean): Promise<number> {
  const { repoRoot } = config;
  const { table, from } = await readTable(config, id);
  const plan = planRenames([table], await readWorkingTree(repoRoot, config.unrelated ?? []));
  const counts = `${plural(plan.texts.size, 'file')} changed, ${plural(plan.moves.length, 'file')} moved`;
  console.info(pc.dim(`renames of ${id}, read from ${from}`));
  if (write) await writePlan(repoRoot, plan);
  console.info(write ? `${checkMark} ${counts}` : counts);
  printList([...plan.texts.keys()].filter((path) => !plan.moves.some(([source]) => source === path)));
  printList(plan.moves.map(([source, target]) => `${source} → ${target}`));
  for (const { heading, lines } of renameChecks(plan.joined, plan.tableFiles, false)) {
    console.info(heading);
    for (const line of lines) console.info(pc.dim(`    ${line}`));
  }
  if (!write && (plan.texts.size > 0 || plan.moves.length > 0)) console.info(pc.dim(`report only. to apply: pnpm cella align rename ${id} --write`));
  return 0;
}
