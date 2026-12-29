// review:unreviewed

import { z } from 'zod';

/** A fork whose `pullBranch` the template's `cella adopt` pulls contributions from. */
export interface ForkConfig {
  /** Display name for the fork (also used as the contrib/<name> branch slug) */
  name: string;
  /** Local path to the fork repository (relative to this config or absolute) */
  localPath: string;
  /**
   * Git remote URL of the fork, such as 'git@github.com:org/fork.git': adopt fetches `pullBranch` from it, whatever the
   * local checkout holds. The local clone still gives the fork's app-maintained folders.
   */
  remoteUrl?: string;
  /** Fork branch that cella pulls contributions from (adopt command) */
  pullBranch: string;
}

/**
 * The app's cella/cella.config.ts. Paths in `ignored`, `pinned` and `unrelated` are exact files or folders, never globs. Three kinds
 * of path need no entry: generated output (a `gen` folder or a `.gen.` name) and the folder of a module with
 * `maintainer: 'app'` are ignored, and a file with an `.app.` name (`env.app.ts`) is pinned.
 */
export interface CellaCliConfig {
  /** Upstream repository URL, e.g. 'git@github.com:cellajs/cella.git'. */
  upstreamUrl: string;

  /** Upstream branch that `upstreamTrack: 'branch'` follows and GitHub file links read (default: 'main'). */
  upstreamBranch?: string;

  /** 'release' (default) upgrades to the latest upstream release tag, 'branch' to the tip of `upstreamBranch`. */
  upstreamTrack?: 'release' | 'branch';

  /** @deprecated The CLI ignores it and merges a fixed set of package.json keys: delete the line. */
  packageJsonKeys?: unknown;

  /** @deprecated The CLI ignores it and links each file as it is upstream: delete the line. */
  fileLinkMode?: unknown;

  /** Paths the app owns whole: upstream never adds, changes or deletes anything under them. */
  ignored?: string[];

  /**
   * Paths where the app's copy wins whole-file: upstream's changes drop, and analyze lists them to adopt by hand. For
   * a template file the app overrides; a file the template leaves to the app carries an `.app.` name and needs no entry.
   */
  pinned?: string[];

  /**
   * Paths of this repository that hold other software than the app built from the template, such as a client on its way
   * out, and no template file: one that holds any stops the upgrade. An upgrade never merges, moves or renames anything
   * there, as under `ignored`, and an alignment's word renames and its grep pass over them.
   */
  unrelated?: string[];

  /** Downstream forks the template pulls contributions from (`cella adopt`). */
  forks?: ForkConfig[];
}

/** Types the app's cella/cella.config.ts. */
export function defineConfig(config: CellaCliConfig): CellaCliConfig {
  return config;
}

/** What the load enforces: strict, as tsx does not typecheck the config. A typo such as `ignoredFolders` fails the load. */
export const cellaConfigSchema = z
  .object({
    upstreamUrl: z.string().min(1),
    upstreamBranch: z.string().min(1).optional(),
    upstreamTrack: z.enum(['release', 'branch']).optional(),
    // Read and ignored: a config that still sets them loads until an alignment deletes the lines
    packageJsonKeys: z.unknown().optional(),
    fileLinkMode: z.unknown().optional(),
    ignored: z.array(z.string()).optional(),
    pinned: z.array(z.string()).optional(),
    unrelated: z.array(z.string()).optional(),
    forks: z
      .array(
        z
          .object({
            name: z.string().min(1),
            localPath: z.string().min(1),
            remoteUrl: z.string().optional(),
            pullBranch: z.string().min(1),
          })
          .strict(),
      )
      .optional(),
  })
  .strict() satisfies z.ZodType<CellaCliConfig>;

/** How one analyze or upgrade run picks and merges upstream. */
export interface EngineOptions {
  /** Overrides the config's `upstreamTrack` for this run. */
  track?: 'release' | 'branch';

  /** The upstream ref this run merges, over `track`: a commit, a tag or a branch on the upstream branch or in a release. */
  ref?: string;

  /** Merge with the app's config as it stands; without it a merge stops when upstream's `ignored` or `pinned` moved past it. */
  keepConfig?: boolean;

  /** Lift every pin but managed files' for this run: the merge reads upstream's full history, earlier dropped changes included. */
  unpinned?: boolean;
}

/** What the upstream commands run on: the app's config, the repository and the upstream ref, and the engine's options. */
export interface RuntimeConfig extends CellaCliConfig, EngineOptions {
  /** The repository the command runs in */
  repoRoot: string;

  /** The upstream branch tip as last fetched (`cella-upstream/main`); analyze and upgrade resolve the ref they merge from. */
  upstreamRef: string;
}
