// review:unreviewed

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CellaCliConfig } from '../config/types';
import { fileExistsAtRef, git, listChangedSinceRef, revParse } from '../utils/git';
import { isAppFile, isGeneratedFile } from '../utils/repo-files';
import { isUpstreamOnly } from './alignments';
import { parseOverrideLists } from './config-gate';
import { configFile, isManagedFile } from './managed-files';
import type { AnalyzedFile, IgnoredUpstreamGroup } from './model';
import { getEffectiveMergeBase } from './upgrade-point';

/** Normalize an override entry: trimmed, no leading `./`, no trailing slash. */
export function normalizeEntry(entry: string): string {
  return entry.trim().replace(/^\.\//, '').replace(/\/+$/, '');
}

/**
 * Whether a file path is owned by any of the given folders: entries are directory prefixes (not
 * globs) that match the path itself or anything nested under it.
 */
export function isUnderAnyFolder(filePath: string, folders: string[]): boolean {
  return folders.some((folder) => {
    const entry = normalizeEntry(folder);
    return filePath === entry || filePath.startsWith(`${entry}/`);
  });
}

/** The config entries no merge touches: the `ignored` ones, and the `unrelated` ones, whose paths hold no template file. */
export function ignoredEntries(config: CellaCliConfig): string[] {
  return [...(config.ignored ?? []), ...(config.unrelated ?? [])];
}

/**
 * Whether a file is inside an ignored or unrelated path, or one every app ignores without listing it: an upstream-only
 * path (alignments) and generated output, which the app's own build step writes.
 */
export function isIgnored(filePath: string, config: CellaCliConfig): boolean {
  return isUpstreamOnly(filePath) || isGeneratedFile(filePath) || isUnderAnyFolder(filePath, ignoredEntries(config));
}

/**
 * Whether a pin holds the app's copy even when the app never edited it: a `pinned` entry or a managed file.
 * A pin by name alone (`isAppFile`) holds only the app's edits, and an unedited stub follows upstream.
 */
export function isHeldPin(filePath: string, config: CellaCliConfig): boolean {
  return isManagedFile(filePath) || isUnderAnyFolder(filePath, config.pinned || []);
}

/** Whether the app's copy of a file wins whole: a `pinned` entry, a managed file, or a file the app fills by its `.app.` name. */
export function isPinned(filePath: string, config: CellaCliConfig): boolean {
  return isHeldPin(filePath, config) || isAppFile(filePath);
}

/**
 * A warning per `unrelated` entry the template has a file at, in any of `refs`: the key is for other software, and an
 * upgrade would leave that file behind.
 */
export async function unrelatedFaults(config: CellaCliConfig, repoRoot: string, refs: string[]): Promise<string[]> {
  const faults: string[] = [];
  for (const entry of config.unrelated ?? []) {
    const held = await Promise.all(refs.map((ref) => fileExistsAtRef(repoRoot, ref, normalizeEntry(entry))));
    if (held.includes(true)) faults.push(`unrelated entry holds a template file (not supported, use ignored): ${entry}`);
  }
  return faults;
}

/** Normalized, deduplicated entries in config order, and a lookup for the most specific one holding a path. */
function entryMatcher(list: string[]): [string[], (path: string) => string | undefined] {
  const entries = [...new Set(list.map(normalizeEntry).filter(Boolean))];
  const mostSpecificFirst = [...entries].sort((a, b) => b.length - a.length);
  return [entries, (path) => mostSpecificFirst.find((entry) => isUnderAnyFolder(path, [entry]))];
}

/**
 * Group `upstreamOnly` files by the most specific `ignored` entry they fall under, for one diff
 * hint per entry. Groups follow the order of `ignored`; managed files and generated output are
 * left out.
 */
export function groupIgnoredUpstreamChanges(files: AnalyzedFile[], ignored: string[]): IgnoredUpstreamGroup[] {
  const [entries, findEntry] = entryMatcher(ignored);
  const groups = new Map<string, IgnoredUpstreamGroup>();

  for (const file of files) {
    if (!file.upstreamOnly || isManagedFile(file.path) || isGeneratedFile(file.path)) continue;
    const entry = findEntry(file.path);
    if (!entry) continue;

    const group = groups.get(entry) ?? { entry, paths: [], added: 0, deleted: 0 };
    group.paths.push(file.path);
    if (!file.existsInApp) group.added++;
    if (!file.existsInUpstream) group.deleted++;
    groups.set(entry, group);
  }

  for (const group of groups.values()) group.paths.sort();
  return entries.flatMap((entry) => groups.get(entry) ?? []);
}

/**
 * Warnings for override entries that cannot work: globs, pins and ignored entries neither the app
 * nor upstream has (an app may ignore a path to keep it from arriving; an entry upstream holds
 * arrives with the merge, a pinned one as the app's first copy). A missing generated path never
 * warns: it appears with its build step. Also pins that do nothing: inside an ignored path (app
 * modules included), absent from upstream (the path is the app's own; the merge base tells a file
 * upstream deleted from one it never had), or identical to upstream (it only drops upstream's next
 * change). Also entries a name already covers: a pin of an `.app.` file and an ignored entry of
 * generated output. An `unrelated` entry warns as a glob, when the app lacks it or when the template has a file there
 * ({@link unrelatedFaults}). Upstream is read at `upstreamRef` as last fetched; while it does not resolve, every entry
 * missing from the app warns and the upstream checks are skipped.
 */
export async function validateOverrides(config: CellaCliConfig, repoRoot: string, upstreamRef?: string): Promise<string[]> {
  const warnings: string[] = [];
  const ignored = config.ignored ?? [];
  const upstream = upstreamRef && (await revParse(repoRoot, upstreamRef)) ? upstreamRef : undefined;
  const pinsUpstreamHas: string[] = [];
  let mergeBase: string | undefined;

  for (const entry of config.pinned ?? []) {
    const path = normalizeEntry(entry);
    const ignoredEntry = ignored.find((folder) => isUnderAnyFolder(path, [folder]));
    if (/[*?]/.test(entry)) warnings.push(`pin uses glob (not supported, use a path or folder): ${entry}`);
    else if (isAppFile(path)) warnings.push(`pin is not needed, the .app. name pins the file: ${entry}`);
    else if (!existsSync(join(repoRoot, path))) {
      // Upstream holds it: the merge brings it as the app's first copy, nothing to warn about.
      if (!upstream || !(await fileExistsAtRef(repoRoot, upstream, path))) warnings.push(`pin not found: ${entry}`);
    } else if (ignoredEntry) warnings.push(`pin does nothing, '${normalizeEntry(ignoredEntry)}' is ignored: ${entry}`);
    else if (!upstream) continue;
    else if (await fileExistsAtRef(repoRoot, upstream, path)) pinsUpstreamHas.push(entry);
    else {
      mergeBase ??= await getEffectiveMergeBase(repoRoot, 'HEAD', upstream);
      const gone = await fileExistsAtRef(repoRoot, mergeBase, path);
      warnings.push(`pin does nothing, ${gone ? 'upstream no longer has it' : 'upstream has no such file'}: ${entry}`);
    }
  }

  if (upstream && pinsUpstreamHas.length > 0) {
    const differs = await listChangedSinceRef(repoRoot, upstream, pinsUpstreamHas.map(normalizeEntry));
    // A pin upstream's own config lists is a file the template leaves to the app: identical until the app fills it in.
    const upstreamSource = await git(['show', `${upstream}:${configFile}`], repoRoot, { ignoreErrors: true });
    const upstreamPins = (upstreamSource && parseOverrideLists(upstreamSource)?.pinned.map(normalizeEntry)) || [];
    for (const entry of pinsUpstreamHas) {
      if (differs.some((changed) => isUnderAnyFolder(changed, [entry]))) continue;
      if (upstreamPins.includes(normalizeEntry(entry))) continue;
      warnings.push(`pin is identical to upstream, it only drops upstream's next change: ${entry}`);
    }
  }

  for (const entry of config.ignored ?? []) {
    const path = normalizeEntry(entry);
    if (/[*?]/.test(entry)) {
      warnings.push(`ignored entry uses glob (not supported, use a path or folder): ${entry}`);
    } else if (isGeneratedFile(path)) {
      warnings.push(`ignored entry is not needed, generated output never merges: ${entry}`);
    } else if (!existsSync(join(repoRoot, path))) {
      if (upstreamRef && (await fileExistsAtRef(repoRoot, upstreamRef, path))) continue;
      warnings.push(`ignored entry not found: ${entry}`);
    }
  }

  for (const entry of config.unrelated ?? []) {
    if (/[*?]/.test(entry)) warnings.push(`unrelated entry uses glob (not supported, use a path or folder): ${entry}`);
    else if (!existsSync(join(repoRoot, normalizeEntry(entry)))) warnings.push(`unrelated entry not found: ${entry}`);
  }
  if (upstream && config.unrelated?.length) {
    // An app that shares no history with upstream has no upgrade point before its first upgrade
    mergeBase ??= await getEffectiveMergeBase(repoRoot, 'HEAD', upstream).catch(() => upstream);
    warnings.push(...(await unrelatedFaults(config, repoRoot, [mergeBase, upstream])));
  }

  return warnings;
}
