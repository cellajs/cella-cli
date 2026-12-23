// review:unreviewed

import { spawnSync } from 'node:child_process';
import { asRecord, workspaceSetting } from '../utils/workspace-yaml';
import { runPnpmAudit } from './pnpm';
import { overrideModule } from './security-plan';

/** The packages an advisory names, before and after the fixes that fit. */
interface RangeFixes {
  fixed: string[];
  reported: string[];
}

/** The packages `pnpm audit` reports, sorted; null when it gave no result. */
async function reportedPackages(repoRoot: string): Promise<string[] | null> {
  const audit = await runPnpmAudit(repoRoot);
  return audit && [...new Set(Object.values(audit.advisories).map((advisory) => advisory.module_name))].sort();
}

/**
 * Move each package an advisory names to the newest version that the ranges asking for it and `minimumReleaseAge`
 * allow; only the lockfile and node_modules change. Returns null when pnpm gave no result or rejected the update.
 * `pnpm audit --fix=update` is no substitute: it excludes a fix younger than the release age from that age.
 */
export async function applyRangeFixes(repoRoot: string): Promise<RangeFixes | null> {
  const before = await reportedPackages(repoRoot);
  if (!before) return null;

  // pnpm rejects the whole update when it leaves a patched version
  const patched = Object.keys(asRecord(workspaceSetting(repoRoot, 'patchedDependencies'))).map(overrideModule);
  const names = before.filter((name) => !patched.includes(name));
  if (names.length === 0) return { fixed: [], reported: before };

  const args = ['-r', 'update', '--depth', 'Infinity', '--no-save', '--', ...names];
  if (spawnSync('pnpm', args, { cwd: repoRoot, stdio: 'inherit' }).status !== 0) return null;

  const reported = await reportedPackages(repoRoot);
  return reported && { fixed: before.filter((name) => !reported.includes(name)), reported };
}
