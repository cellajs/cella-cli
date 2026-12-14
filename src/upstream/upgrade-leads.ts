// review status:unreviewed

import { resolveTrunk } from '../config/load';
import type { RuntimeConfig } from '../config/types';
import { git } from '../utils/git';
import { alignmentsDir, grepAlignmentTerms } from './alignments';
import { resolveTrunkRef } from './upgrade-branch';
import { readUpgradePointAtRef } from './upgrade-point';

/** The template's reference modules: an app's product modules copy `attachment`, its channel modules `organization`. */
export const referenceModules = ['backend', 'frontend'].flatMap((side) =>
  ['attachment', 'organization'].map((name) => `${side}/src/modules/${name}`),
);
const specFile = 'sdk/gen/openapi.json';
const sourceLocalesDir = 'shared/locales/en';

type Hit = { file: string; line: number };

/** What the upgrade's own commits tell beyond its alignments, for the range from the trunk's upgrade point to the app's. */
export interface UpgradeLeads {
  /** The trunk's upgrade point. */
  from: string;
  /** Commits of the range that changed a reference module, oldest first, those without `!` before the `!` ones. */
  referenceCommits: Array<{ hash: string; subject: string }>;
  /** Operation ids and source-language locale keys the range removed that app files still name. */
  removedStillNamed: Array<{ name: string; hits: Hit[] }>;
}

/** The upgrade's leads; null on the trunk itself, or before the trunk records an upgrade. */
export async function readUpgradeLeads(config: RuntimeConfig, ref: string, inFiles: (path: string) => boolean): Promise<UpgradeLeads | null> {
  const { repoRoot } = config;
  const from = await readUpgradePointAtRef(repoRoot, await resolveTrunkRef(repoRoot, resolveTrunk(config)));
  if (!from || from === ref) return null;

  const log = await git(['log', '--reverse', '--format=%h%x09%s', `${from}..${ref}`, '--', ...referenceModules], repoRoot, { ignoreErrors: true });
  const commits = log
    .split('\n')
    .filter(Boolean)
    .map((line) => ({ hash: line.split('\t')[0], subject: line.split('\t')[1] ?? '' }));
  const breaking = (commit: { subject: string }) => /^\w+(\([^)]*\))?!:/.test(commit.subject);

  const removed = async (read: (at: string) => Promise<Set<string>>) => {
    const [before, after] = await Promise.all([read(from), read(ref)]);
    return [...before].filter((name) => !after.has(name));
  };
  const names = [...(await removed((at) => operationIds(repoRoot, at))), ...(await removed((at) => localeKeys(repoRoot, at)))];
  const hits = await Promise.all(names.map(async (name) => ({ name, hits: await grepAlignmentTerms(repoRoot, [name], inFiles) })));

  return {
    from,
    referenceCommits: [...commits.filter((commit) => !breaking(commit)), ...commits.filter(breaking)],
    removedStillNamed: hits.filter((entry) => entry.hits.length > 0),
  };
}

async function operationIds(cwd: string, ref: string): Promise<Set<string>> {
  const raw = await git(['show', `${ref}:${specFile}`], cwd, { ignoreErrors: true });
  const spec: { paths?: Record<string, Record<string, { operationId?: unknown }>> } = raw ? JSON.parse(raw) : {};
  const operations = Object.values(spec.paths ?? {}).flatMap((item) => Object.values(item));
  return new Set(operations.map((operation) => operation?.operationId).filter((id): id is string => typeof id === 'string'));
}

/** Keys of every source-language locale file, whatever namespace holds them: a key that moves is no removal. */
async function localeKeys(cwd: string, ref: string): Promise<Set<string>> {
  const listing = await git(['ls-tree', '--name-only', `${ref}:${sourceLocalesDir}`], cwd, { ignoreErrors: true });
  const files = listing.split('\n').filter((name) => name.endsWith('.json'));
  const texts = await Promise.all(files.map((name) => git(['show', `${ref}:${sourceLocalesDir}/${name}`], cwd, { ignoreErrors: true })));
  return new Set(texts.flatMap((text) => (text ? Object.keys(JSON.parse(text)) : [])));
}

/**
 * The one `pnpm generate` for the open schema alignments, with their `hints.json` joined, and a command per `data.sql`
 * the agent places by hand; null without a schema alignment.
 */
export async function readGenerateLead(repoRoot: string, ref: string, ids: string[]): Promise<{ command: string; dataSql: string[] } | null> {
  if (ids.length === 0) return null;
  let hints: unknown[] = [];
  const dataSql: string[] = [];
  for (const id of ids) {
    const dir = `${alignmentsDir}/${id}`;
    const files = (await git(['ls-tree', '--name-only', `${ref}:${dir}`], repoRoot, { ignoreErrors: true })).split('\n');
    if (files.includes('hints.json')) hints = hints.concat(JSON.parse(await git(['show', `${ref}:${dir}/hints.json`], repoRoot)));
    if (files.includes('data.sql')) dataSql.push(`git show ${ref.slice(0, 9)}:${dir}/data.sql`);
  }
  const hintsFlag = hints.length > 0 ? ` --hints '${JSON.stringify(hints).replaceAll("'", "'\\''")}'` : '';
  return { command: `cd backend && pnpm tsx scripts/generate.ts --name <name>${hintsFlag}`, dataSql };
}
