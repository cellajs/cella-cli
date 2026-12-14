// review status:unreviewed

import { readAppliedEngine } from '../../lib/deploy/applied-engine';
import type { BootDiag } from '../../lib/deploy/boot-diag';
import { git } from '../../lib/deploy/git-remote';
import { parseReleaseManifest, type ReleaseManifest, releaseManifestKey } from '../../lib/deploy/release-archives';
import { readObjectText, readRotations, storedBeforeKeyRotation } from '../../lib/stack/control-store';
import { repoRoot } from '../../lib/utils/paths';
import { type InfraContext, stackNameFor } from '../shared';

/**
 * A release's manifest with the time Object Storage stored it, which the deploy reuses with its archives; undefined once the bucket let it
 * expire, or before its first build.
 */
export async function readManifest(diag: BootDiag, sha: string): Promise<{ manifest: ReleaseManifest; modified?: Date } | undefined> {
  const { body, modified } = await readObjectText(diag.control, diag.bucket, releaseManifestKey(sha));
  return body ? { manifest: parseReleaseManifest(body, sha), modified } : undefined;
}

/** The manifest a deploy would reuse. One stored before the last key rotation counts as missing: a lost deploy key could have written it. */
export async function reusedManifest(context: InfraContext, diag: BootDiag, sha: string): Promise<ReleaseManifest | undefined> {
  const [stored, { rotations }] = await Promise.all([readManifest(diag, sha), readRotations(diag.control, diag.bucket, stackNameFor(context))]);
  return stored && !storedBeforeKeyRotation(stored.modified, rotations.keys?.at) ? stored.manifest : undefined;
}

/**
 * Whether a release deploys on what the last apply published: its description is the applied one. Only its build tells the description, so
 * a release without one is `unknown`, unless the apply ran at its commit.
 */
export async function releaseFit(context: InfraContext, diag: BootDiag, sha: string): Promise<'fits' | 'differs' | 'unknown'> {
  const [manifest, applied] = await Promise.all([
    reusedManifest(context, diag, sha),
    readAppliedEngine(diag.control, diag.bucket, context.environment),
  ]);
  if (!applied) return 'unknown';
  if (manifest) return manifest.description === applied.descriptionHash ? 'fits' : 'differs';
  return applied.commit === sha ? 'fits' : 'unknown';
}

/** Whether this checkout stands on a commit made after `sha`, with it in its history. False when git does not hold `sha`. */
export async function checkoutIsPast(sha: string): Promise<boolean> {
  try {
    await git(undefined, ['-C', repoRoot, 'merge-base', '--is-ancestor', sha, 'HEAD']);
    return (await git(undefined, ['-C', repoRoot, 'rev-parse', 'HEAD'])).trim() !== sha;
  } catch {
    return false;
  }
}
