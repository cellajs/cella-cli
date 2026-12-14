// review status:unreviewed

/**
 * Unit tests for the git helpers in src/utils/git.ts, against real temp repos: commit listing, ancestry and
 * merge-commit flattening; plus the effective merge-base from src/upstream/upgrade-point.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createManifestRepo, exec, makeCommit, write } from '../../tests/helpers/test-env';
import { getEffectiveMergeBase, storeUpgradePoint } from '../upstream/upgrade-point';
import { flattenBranch, isAncestor, listBranchMergeCommits, listCommitsBetween } from './git';

describe('git parsing', () => {
  let repoPath: string;

  beforeEach(() => {
    repoPath = createManifestRepo();
  });

  afterEach(() => {
    fs.rmSync(repoPath, { recursive: true, force: true });
  });

  describe('listCommitsBetween', () => {
    it('limits the list to the newest commits, still oldest-first', async () => {
      const baseRef = exec('git rev-parse HEAD', repoPath);

      for (const n of [1, 2, 3, 4, 5]) {
        fs.writeFileSync(path.join(repoPath, `n${n}.txt`), `${n}\n`);
        exec(`git add -A && git commit -m "commit ${n}"`, repoPath);
      }

      const commits = await listCommitsBetween(repoPath, baseRef, 'HEAD', 3);

      expect(commits.map((c) => c.message)).toEqual(['commit 3', 'commit 4', 'commit 5']);
    });
  });

  describe('isAncestor', () => {
    it('throws for a commit the clone lacks: git cannot answer, which is no "no"', async () => {
      await expect(isAncestor(repoPath, 'f'.repeat(40), 'HEAD')).rejects.toThrow();
    });
  });

  describe('getEffectiveMergeBase', () => {
    /** Commit feature.txt on a new `feature` branch and return to main. Returns the feature tip. */
    function createFeatureBranch(): string {
      exec('git checkout -b feature', repoPath);
      const featureHash = makeCommit(repoPath, { files: { 'feature.txt': 'feature\n' }, message: 'feature' });
      exec('git checkout main', repoPath);
      return featureHash;
    }

    /** Write a working-tree upgrade manifest that records `sha` as the upgrade point. */
    function writeManifest(sha: string): void {
      write(repoPath, { 'cella/cella.manifest.json': `${JSON.stringify({ upstream: { commit: sha } })}\n` });
    }

    it('uses git merge-base when no manifest is committed', async () => {
      createFeatureBranch();

      expect(await getEffectiveMergeBase(repoPath, 'main', 'feature')).toBe(exec('git merge-base main feature', repoPath));
    });

    it('recovers the squash-upgrade point from the committed manifest alone (fresh clone, no local refs)', async () => {
      const featureHash = createFeatureBranch();

      // Commit a manifest recording the upstream commit a squash upgrade merged, without storing any
      // local refs: the state of a fresh clone or a second maintainer's machine.
      writeManifest(featureHash);
      exec('git add -A && git commit -m "upgrade manifest"', repoPath);

      expect(await getEffectiveMergeBase(repoPath, 'main', 'feature')).toBe(featureHash);
    });

    it('does not trust a manifest that only exists in the working tree (aborted upgrade)', async () => {
      const featureHash = createFeatureBranch();
      const gitBase = exec('git merge-base main feature', repoPath);

      // An aborted upgrade can leave the manifest in the working tree and the ref recorded.
      // Nothing was committed, so nothing was integrated.
      writeManifest(featureHash);
      await storeUpgradePoint(repoPath, featureHash);

      expect(await getEffectiveMergeBase(repoPath, 'main', 'feature')).toBe(gitBase);
    });
  });

  describe('listBranchMergeCommits / flattenBranch', () => {
    /**
     * Build the shape of a manually-committed upgrade merge: an "upstream" branch whose history
     * contains its own internal merge commit, merged into an upgrade branch cut from main.
     */
    function setupMergedUpgradeBranch(): void {
      // Upstream history with an internal merge (fa merges fb).
      exec('git checkout -b fa main', repoPath);
      fs.writeFileSync(path.join(repoPath, 'a.txt'), 'a\n');
      exec('git add -A && git commit -m "upstream a"', repoPath);
      exec('git checkout -b fb main', repoPath);
      fs.writeFileSync(path.join(repoPath, 'b.txt'), 'b\n');
      exec('git add -A && git commit -m "upstream b"', repoPath);
      exec('git checkout fa', repoPath);
      exec('git merge fb --no-ff -m "upstream internal merge"', repoPath);

      // Upgrade branch from main: one normal commit, then a manual merge of the upstream branch.
      exec('git checkout -b cella/upgrade/test main', repoPath);
      fs.writeFileSync(path.join(repoPath, 'own.txt'), 'own\n');
      exec('git add -A && git commit -m "own commit"', repoPath);
      exec('git merge fa --no-ff -m "manual merge of upstream"', repoPath);
    }

    it('returns no merge commits for a branch of plain commits', async () => {
      exec('git checkout -b cella/upgrade/plain main', repoPath);
      fs.writeFileSync(path.join(repoPath, 'own.txt'), 'own\n');
      exec('git add -A && git commit -m "own commit"', repoPath);

      expect(await listBranchMergeCommits(repoPath, 'main')).toEqual([]);
    });

    it("lists the branch's own merge commits but not merges inside merged-in history", async () => {
      setupMergedUpgradeBranch();

      const merges = await listBranchMergeCommits(repoPath, 'main');
      expect(merges).toHaveLength(1);
      expect(exec(`git log -1 --format=%s ${merges[0]}`, repoPath)).toBe('manual merge of upstream');
    });

    it('flattens a merged branch to one commit with identical content', async () => {
      setupMergedUpgradeBranch();
      const treeBefore = exec('git rev-parse HEAD^{tree}', repoPath);

      await flattenBranch(repoPath, 'main', 'chore: upgrade upstream cella abc1234');

      // One single-parent commit on top of main, same tree, upstream history unreachable.
      expect(exec('git rev-list --count main..HEAD', repoPath)).toBe('1');
      expect(exec('git rev-parse HEAD^{tree}', repoPath)).toBe(treeBefore);
      expect(exec('git rev-parse HEAD^', repoPath)).toBe(exec('git rev-parse main', repoPath));
      expect(exec('git log -1 --format=%s', repoPath)).toBe('chore: upgrade upstream cella abc1234');
      expect(await listBranchMergeCommits(repoPath, 'main')).toEqual([]);
      // Content from both upstream sides and the branch's own commit is intact.
      expect(fs.existsSync(path.join(repoPath, 'a.txt'))).toBe(true);
      expect(fs.existsSync(path.join(repoPath, 'b.txt'))).toBe(true);
      expect(fs.existsSync(path.join(repoPath, 'own.txt'))).toBe(true);
    });
  });
});
