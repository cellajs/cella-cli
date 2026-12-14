// review status:unreviewed

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { configFile } from '../upstream/managed-files';
import { errorMessage } from '../utils/errors';
import { resolveModuleFolders } from './app-modules';
import { type CellaCliConfig, cellaConfigSchema } from './types';

/** Default git remote name used to point at the upstream repository. */
export const defaultUpstreamRemote = 'cella-upstream';

/**
 * The app's trunk, which `cella upgrade` cuts its branch from and opens the PR into; also the upstream branch when a
 * config omits `upstreamBranch`, and cella's fork-compare base.
 */
export const defaultBranch = 'main';

/** Prefix of the branch each `cella upgrade` run cuts, such as `cella/upgrade/20260702-1430`. */
export const upgradeBranchPrefix = 'cella/upgrade';

/** Whether the repo at `repoPath` is upstream cella itself (its root package.json is named 'cella'). */
export function isUpstreamRepo(repoPath: string): boolean {
  return JSON.parse(readFileSync(join(repoPath, 'package.json'), 'utf8')).name === 'cella';
}

/** Whether `branch` is one of the temporary integration branches `cella upgrade` cuts. */
export function isUpgradeBranch(branch: string): boolean {
  return branch.startsWith(`${upgradeBranchPrefix}/`);
}

/** A new branch per upgrade run, so each PR holds that upgrade's upstream changes alone. */
export function buildUpgradeBranchName(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `${upgradeBranchPrefix}/${stamp}`;
}

/** The track a run follows, `release` by default, and the upstream branch's ref, which the branch track merges. */
export function resolveUpstream(config: CellaCliConfig): {
  track: 'release' | 'branch';
  branchRef: string;
} {
  const track = config.upstreamTrack ?? 'release';
  const branch = config.upstreamBranch ?? defaultBranch;
  const branchRef = `${defaultUpstreamRemote}/${branch}`;
  return { track, branchRef };
}

/** Loads cella/cella.config.ts of `repoRoot`. */
export async function loadConfig(repoRoot: string): Promise<CellaCliConfig> {
  const configPath = join(repoRoot, configFile);

  if (!existsSync(configPath)) {
    throw new Error(`config file not found: ${configPath}`);
  }

  // Resolve symlinks and validate the path stays within the repository
  const realConfigPath = realpathSync(configPath);
  const realRepoRoot = realpathSync(resolve(repoRoot));
  if (!realConfigPath.startsWith(`${realRepoRoot}/`)) {
    throw new Error('config path resolves outside the repository');
  }

  let configModule: { default?: unknown };
  try {
    configModule = await import(realConfigPath);
  } catch (error) {
    // Syntax/runtime errors while evaluating the config must fail closed: a config that
    // cannot be loaded means upgrade protections (ignored/pinned) are unknown.
    throw new Error(`failed to load ${configPath}: ${errorMessage(error)}`);
  }

  // Strict schema validation.
  const result = cellaConfigSchema.safeParse(configModule.default);
  if (!result.success) {
    throw new Error(`invalid ${configPath}:\n${z.prettifyError(result.error)}`);
  }
  const config: CellaCliConfig = result.data;

  // The folders of `maintainer: 'app'` modules are app territory: they join `ignored`
  const appModuleFolders = resolveModuleFolders(realRepoRoot, 'app');
  if (appModuleFolders.length > 0) config.ignored = [...new Set([...(config.ignored ?? []), ...appModuleFolders])];

  return config;
}
