// review status:unreviewed

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import semver from 'semver';
import pc from '../utils/colors';
import { warningMark } from '../utils/display';
import { git } from '../utils/git';
import { printable } from '../utils/terminal-text';

/** Paths whose change decides what `pnpm install`, `pnpm check`, a git hook or CI runs. */
const runConfigPath =
  /^(\.github\/(workflows|actions)\/|patches\/|(pnpm-workspace\.yaml|(\.config\/)?\.?lefthook(-local)?\.(ya?ml|json|toml)|\.pnpmfile\.[cm]?js|(.*\/)?(\.npmrc|action\.ya?ml))$)/;

/** The package.json keys whose entries install a package. */
const dependencyKeys = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

/** A package.json as far as {@link packageRunEntries} reads it. */
type PackageEntries = Record<string, Record<string, unknown> | undefined>;

/** A changed file that decides what runs. */
export interface RunChange {
  path: string;
  /** For a package.json that parses: what in it changed that decides what runs; empty for the whole file */
  entries: string[];
}

/**
 * Whether a dependency spec resolves from the registry under its own name or inside the merged tree: a semver range,
 * `workspace:` or `catalog:`. A tag, a URL, a path, a git spec or an `npm:` alias, which puts another package under
 * the name, is not.
 */
function registrySpec(spec: unknown): boolean {
  if (typeof spec !== 'string') return false;
  return /^(workspace|catalog):/.test(spec) || semver.validRange(spec) !== null;
}

/** The entries of one package.json change that decide what runs: scripts, the `pnpm` field, specs off the registry. */
function packageRunEntries(before: PackageEntries, after: PackageEntries): string[] {
  const entries = JSON.stringify(before.pnpm) === JSON.stringify(after.pnpm) ? [] : ['pnpm'];
  for (const key of ['scripts', ...dependencyKeys]) {
    const [was, now] = [before[key] ?? {}, after[key] ?? {}];
    for (const name of new Set([...Object.keys(was), ...Object.keys(now)])) {
      const spec = now[name];
      if (spec === was[name]) continue;
      // An entry the merge removed runs nothing
      if (spec === undefined) continue;
      if (key === 'scripts') entries.push(`scripts.${name}`);
      else if (!registrySpec(spec)) entries.push(`${key}.${name} ${String(spec)}`);
    }
  }
  return entries;
}

/**
 * What the change from commit `from` to `to` (the working tree when absent) brings that decides what
 * runs: the files {@link runConfigPath} matches, and each package.json whose scripts, `pnpm` field
 * or dependency specs off the registry change. A package.json that does not parse is listed whole.
 */
export async function listRunChanges(repoRoot: string, from: string, to?: string): Promise<RunChange[]> {
  const diff = await git(['diff', '-z', '--name-only', '--no-renames', from, ...(to ? [to] : [])], repoRoot);
  // A file the merge wrote and did not stage is in no diff against a commit
  const untracked = to ? '' : await git(['ls-files', '-z', '--others', '--exclude-standard'], repoRoot);
  const read = async (ref: string | undefined, path: string): Promise<PackageEntries | null> => {
    const file = join(repoRoot, path);
    let raw = '';
    if (ref) raw = await git(['show', `${ref}:${path}`], repoRoot, { ignoreErrors: true });
    try {
      // A package.json that is a folder, or a symlink to one, is listed whole
      if (!ref && existsSync(file)) raw = readFileSync(file, 'utf8');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return null;
    }
  };

  const changes: RunChange[] = [];
  for (const path of `${diff}\0${untracked}`.split('\0').filter(Boolean)) {
    if (runConfigPath.test(path)) changes.push({ path, entries: [] });
    if (!/(^|\/)package\.json$/.test(path)) continue;
    const [before, after] = await Promise.all([read(from, path), read(to, path)]);
    const entries = before && after ? packageRunEntries(before, after) : [];
    if (!before || !after || entries.length > 0) changes.push({ path, entries });
  }
  return changes;
}

/** Print `changes` under a warning `header`, one `→ path entries` line each; nothing without changes. */
export function printRunChanges(header: string, changes: RunChange[]): void {
  if (changes.length === 0) return;
  console.info();
  console.info(`${warningMark} ${pc.yellow(header)}`);
  for (const { path, entries } of changes) {
    const detail = entries.length > 0 ? ` ${pc.dim(printable(entries.join(', ')))}` : '';
    console.info(`    ${pc.dim('→')} ${printable(path)}${detail}`);
  }
}
