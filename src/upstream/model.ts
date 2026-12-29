// review:unreviewed

import type { CommitRangeEntry } from '../utils/git';

/** Who changed a file since the upgrade point, as `analyze --json` prints it; a deletion counts as a change. */
export type FileStatus =
  | 'identical' // The app matches upstream
  | 'ahead' // Pinned, the app changed it and upstream did not
  | 'local' // Only in the app, never in upstream
  | 'drifted' // The app changed it and upstream did not, unprotected
  | 'behind' // Upstream changed it and the app did not; a pinned copy stays (a masking pin)
  | 'diverged' // Both changed it, unprotected
  | 'pinned' // Pinned and both changed it, or protected and upstream moved it
  | 'ignored' // Under an ignored path, whoever changed it
  | 'deleted' // The app deleted it, and the deletion stays
  | 'renamed'; // Upstream moved a file the app left unchanged

/**
 * What the upgrade does with a file, decided by the classifier; analyze reports the same. git's merge
 * carries out `none`, `take`, `merge` and `remove`; the upgrade itself only `keep` and `move`.
 */
type Resolution =
  | 'none' // the merge leaves the file as the app has it
  | 'take' // upstream's copy, at its new path when `renamedFrom` is set
  | 'merge' // git's 3-way result stands, a conflict keeps its markers
  | 'keep' // the app's copy, or its absence, whatever the merge brought
  | 'move' // the app's copy at `renamedFrom` moves to the path upstream moved it to
  | 'remove'; // the app's copy goes, as upstream deleted it

/** Analyzed file with status and metadata */
export interface AnalyzedFile {
  path: string;
  status: FileStatus;
  resolution: Resolution;
  /** True if file is in ignored list */
  isIgnored: boolean;
  /** True if file is in pinned list */
  isPinned: boolean;
  /** True if the file exists in the app */
  existsInApp: boolean;
  /** True if file exists in upstream */
  existsInUpstream: boolean;
  /** Relative date when file was last changed (since merge-base) */
  changedAt?: string;
  /** Unix epoch seconds of the last change, for sorting */
  changedTs?: number;
  /** Short commit hash of the last change */
  changedCommit?: string;
  /** For diverged files: relative date of upstream change */
  upstreamChangedAt?: string;
  /** For diverged files: Unix epoch seconds of the upstream change, for sorting */
  upstreamChangedTs?: number;
  /** For diverged files: short commit hash of the upstream change */
  upstreamCommit?: string;
  /** The path upstream moved the file from; `move` carries the app's copy from it. */
  renamedFrom?: string;
  /**
   * The path the app moved its copy to, on a `merge` that brings upstream's change there: the path itself where upstream
   * moved the file to it too.
   */
  movedTo?: string;
  /**
   * What becomes of the app's copy at `renamedFrom` where it does not move along: it stays when the app edited it, is
   * deleted when it did not, or there is none. Set on a file upstream moved out of protection (at a path that is neither
   * ignored nor pinned), and on one it moved onto the app's own file under an ignored path.
   */
  oldCopy?: 'stays' | 'deleted' | 'absent';
  /** What upstream did to the file the app moved here, or to the folder of the app's own file, where no merge brings it. */
  unmerged?: Pick<UnmergedFile, 'kind' | 'other'>;
  /**
   * Protected (pinned/ignored) files only: both sides changed since the merge-base, a deletion
   * included. The app side wins whole-file, so upstream's changes to this path are dropped by the upgrade.
   */
  upstreamChanged?: boolean;
  /** For `upstreamChanged` and `upstreamOnly` files: lines upstream changed since the merge-base (undefined for binary) */
  upstreamChangedLines?: number;
  /** `drifted` files only: the app's copy differs from upstream in its review line alone, which is no drift. */
  reviewLineOnly?: boolean;
  /** For `upstreamChanged` and `upstreamOnly` files: upstream's change is binary, which has no line count. */
  upstreamBinary?: boolean;
  /**
   * Ignored files only: upstream changed, added or deleted the file since the merge-base and the
   * app did not touch it. Ignored paths never merge, so without this flag the change stays unseen
   * (new config keys, version bumps). Managed files and generated output (`isGeneratedFile`) are
   * never flagged.
   */
  upstreamOnly?: boolean;
  /**
   * Pinned `ahead` files only: lines present upstream but absent from the app (undefined for
   * binary). Independent of the upgrade point, so it also shows upstream content dropped by an
   * earlier upgrade, or removed on purpose; only a diff can tell.
   */
  upstreamLinesAbsent?: number;
}

/**
 * What the new path of a moved file holds: upstream's copy (`arrives`), a conflict of it with the app's own file there
 * (`conflicts`), or that own file alone, at an ignored path (`kept`).
 */
export const leftOutcomes = ['arrives', 'conflicts', 'kept'] as const;

/** A file upstream moved out of a protected path, or into an ignored one the app has its own file at. */
export interface LeftFile {
  from: string;
  to: string;
  outcome: (typeof leftOutcomes)[number];
  /** Whether the app's copy stays at the old path: an edited one does, an unedited one is deleted. */
  stays: boolean;
}

/**
 * What no merge brings to a file of the app: upstream moved the original of a file the app moved to another path
 * (`moved`), deleted it (`deleted`), or changed it at a path that is protected (`changed`), or moved the folder an app file
 * is in (`folder`).
 */
export const unmergedKinds = ['moved', 'deleted', 'changed', 'folder'] as const;

/** A file of the app that stays as it is at `path`, with no conflict, while upstream moved, deleted or changed what it belongs to. */
export interface UnmergedFile {
  path: string;
  kind: (typeof unmergedKinds)[number];
  /** The new path or folder in upstream (`moved`, `folder`), or the original's path. */
  other: string;
}

/** Summary counts by status */
export interface AnalysisSummary {
  /** Changed package/config files that are handled separately from the normal merge categories */
  managed: number;
  identical: number;
  ahead: number;
  local: number;
  drifted: number;
  behind: number;
  diverged: number;
  pinned: number;
  ignored: number;
  deleted: number;
  renamed: number;
}

/** Upstream as one analyze or upgrade run resolved it. */
export interface UpstreamContext {
  /** The ref merged from: the upstream branch tip, a release tag ref or a `--ref` commit sha */
  ref: string;
  /** The release tag when the run moves to a release */
  releaseTag?: string;
  /** The last upgrade point: the base of the 3-way analysis */
  mergeBase: string;
  /** The base of the merge itself: the upgrade point, or git's own merge base under `--unpinned` */
  mergeRef: string;
  /**
   * Set when an alignment's word renames apply to both sides: `mergeBase` and `mergeRef` are then commits holding the
   * renames, and this gives the path the renames moved a path of the merge's base to.
   */
  renamePath?: (path: string) => string;
  /** The commit `ref` names */
  commit: CommitRangeEntry;
  /** Upstream commits since the upgrade point */
  commitCount: number;
  /** Upstream's GitHub repository, for links */
  gitHub?: { slug: string; url: string };
}

/** What an analyze or upgrade run found, and for an upgrade what it merged. */
export interface MergeResult {
  files: AnalyzedFile[];
  summary: AnalysisSummary;
  conflicts: string[];
  /** Upstream GitHub URL base for commit links */
  upstreamGitHubUrl?: string;
  /** Upstream commit info */
  upstreamCommit?: CommitRangeEntry;
  /** Upstream commits since the upgrade point */
  upstreamCommitCount?: number;
  /** Files that were auto-merged by git (diverged without remaining conflicts) */
  autoMergedFiles?: string[];
  /**
   * Protected (pinned/ignored) files resolved to the app side although upstream also changed
   * them: upstream's hunks were dropped, not merged. Review each against upstream.
   */
  protectedConflicts?: string[];
  /** `<merge-base>..<upstream>` range of short SHAs: what upstream changed since the last upgrade, for the review page. */
  upstreamDiffRange?: string;
  /** The app side a dry run classified when it is not HEAD: the commit holding the app with an alignment's word renames applied. */
  appRef?: string;
  /** How upstream's own CLI config changed since the merge-base, where the app config does not follow. */
  upstreamOverrides?: UpstreamOverridesReport;
  /** Files flagged `upstreamOnly`, grouped by the `ignored` entry they fall under (config order). */
  ignoredUpstreamChanges?: IgnoredUpstreamGroup[];
  /**
   * Upstream alignments: how many the incoming ref holds, which ones upstream added since the
   * upgrade point, and the ones open in the app after the run. An upgrade opens the arrivals; a dry run
   * leaves them out of `open`.
   */
  alignments?: { total: number; arrived: string[]; open: string[] };
}

/** Entries of one CLI config list (`pinned` or `ignored`) that the app config does not mirror. */
export interface OverrideListChanges {
  /** Entries upstream added since the merge-base that the app list lacks. */
  added: string[];
  /** Entries upstream removed since the merge-base that the app list still carries. */
  removed: string[];
  /** Entries upstream renamed that the app never carried under either path: informational, never a stop. */
  moved?: { from: string; to: string }[];
  /** Entries the app carries that upstream renamed; `coveredBy`, the app entry that already protects the new path, makes it no stop. */
  renamed?: { from: string; to: string; coveredBy?: string }[];
  /** Folders the app carries that upstream replaced by entries beneath them. Never a stop: the app's entry still covers those. */
  narrowed?: { from: string; to: string[] }[];
}

/**
 * Upstream CLI config changes the app should review. The CLI config is managed (never merged),
 * so new upstream `pinned`/`ignored` entries only reach the app by
 * hand. `unreadable` means upstream's config was missing or unparsable at one side (`base` =
 * merge-base, `incoming` = upstream ref), so nothing was compared.
 */
export type UpstreamOverridesReport =
  | {
      type: 'changes';
      pinned: OverrideListChanges;
      ignored: OverrideListChanges;
    }
  | { type: 'unreadable'; side: 'base' | 'incoming' };

/** Upstream-only changes under one `ignored` entry. */
export interface IgnoredUpstreamGroup {
  /** The `ignored` entry (configured or derived from an app-owned module) the files fall under. */
  entry: string;
  /** Changed paths under the entry, sorted. */
  paths: string[];
  /** Paths the app lacks (new upstream files). */
  added: number;
  /** Paths upstream deleted (the app keeps them). */
  deleted: number;
}
