// review:unreviewed

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import semver from 'semver';
import { errorMessage } from '../utils/errors';
import { isRecord } from '../utils/guards';

/**
 * Where the environments file lives in the repository, relative to its root. It says what an environment deploys: production the newest
 * release, any other environment only what its line names. A line also pins a release or a commit, or raises the retry counter; an
 * environment that follows the releases takes `releases` or a release tag only. Every scheduled run of the main job reads it, as data.
 */
export const environmentsFile = 'cella/infra/environments';

/** How an environment's target is found. */
type TargetRule = { kind: 'branch'; branch: string } | { kind: 'releases' } | { kind: 'pin'; ref: string };

/** One environment's line: its rule, and the retry counter a person raises to have the same target deployed again. */
interface EnvironmentLine {
  environment: string;
  rule: TargetRule;
  retry: number;
}

/** A ref as `git ls-remote` lists it. Annotated tags come twice: the tag object, and `^{}` with the commit it points to. */
export interface RemoteRef {
  sha: string;
  ref: string;
}

/** The environment's target: a commit, the retry counter, and how it was found (for the record and the log). */
export interface Target {
  environment: string;
  sha: string;
  retry: number;
  source: string;
}

/** A full commit id. */
export const fullCommitPattern = /^[0-9a-f]{40}$/;
const releaseTag = /^\d+\.\d+\.\d+$/;

function parseRule(word: string): TargetRule {
  if (word === 'releases') return { kind: 'releases' };
  if (word.startsWith('branch:') && word.length > 'branch:'.length) return { kind: 'branch', branch: word.slice('branch:'.length) };
  if (fullCommitPattern.test(word) || releaseTag.test(word)) return { kind: 'pin', ref: word };
  throw new Error(`'${word}' is no target: write branch:<name>, releases, a release tag such as 0.18.1, or a full commit id`);
}

/**
 * Read the environments file: `<environment> <target> [retry <n>]` per line, `#` to the end of a line is a comment. A file that names an
 * environment twice, or writes a target or a counter it cannot read, is rejected whole: a deploy must never guess.
 */
export function parseEnvironmentsFile(text: string): Map<string, EnvironmentLine> {
  const lines = new Map<string, EnvironmentLine>();
  text.split('\n').forEach((raw, index) => {
    const words = (raw.split('#')[0] ?? '').trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return;
    const where = `${environmentsFile}:${index + 1}`;
    const [environment, target, keyword, count, ...rest] = words;
    if (!environment || !target || rest.length > 0 || (keyword !== undefined && (keyword !== 'retry' || count === undefined))) {
      throw new Error(`${where}: expected '<environment> <target> [retry <n>]', got '${raw.trim()}'`);
    }
    if (!/^[a-z][a-z0-9-]*$/.test(environment)) throw new Error(`${where}: '${environment}' is no environment name`);
    if (lines.has(environment)) throw new Error(`${where}: ${environment} has a line already`);
    const retry = count === undefined ? 0 : Number(count);
    if (!Number.isInteger(retry) || retry < 0) throw new Error(`${where}: the retry counter must be a whole number, got '${count}'`);
    let rule: TargetRule;
    try {
      rule = parseRule(target);
    } catch (error) {
      throw new Error(`${where}: ${errorMessage(error)}`);
    }
    // Merging a line is not publishing a release: an environment that follows the releases takes no commit and no branch from a line.
    if (deploysReleasesOnly(environment) && (rule.kind === 'branch' || (rule.kind === 'pin' && !releaseTag.test(rule.ref)))) {
      throw new Error(`${where}: ${environment} deploys releases only: write releases or a release tag such as 0.18.1, got '${target}'`);
    }
    lines.set(environment, { environment, rule, retry });
  });
  return lines;
}

/** The environments file of the checkout at `root`; '' without one. */
export function localEnvironmentsText(root: string): string {
  const file = join(root, environmentsFile);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

/** The rule of an environment without a line: production follows the releases, and any other environment has none, so it deploys nothing. */
export function defaultRule(environment: string): TargetRule | undefined {
  return environment === 'production' ? { kind: 'releases' } : undefined;
}

/** Whether the environment deploys releases only, whatever its line says: one whose default follows the releases. */
export function deploysReleasesOnly(environment: string): boolean {
  return defaultRule(environment)?.kind === 'releases';
}

/** The commit a tag points to: the `^{}` line of an annotated tag, else the tag's own line. */
function tagCommit(refs: readonly RemoteRef[], tag: string): string | undefined {
  return refs.find((ref) => ref.ref === `refs/tags/${tag}^{}`)?.sha ?? refs.find((ref) => ref.ref === `refs/tags/${tag}`)?.sha;
}

/**
 * The release tags that point to the commit: tags of the form `X.Y.Z`, an annotated tag by the commit on its peeled line. The tag object
 * of an annotated tag is no release commit.
 */
function releaseTagsOf(refs: readonly RemoteRef[], sha: string): string[] {
  return releaseTags(refs).filter((tag) => tagCommit(refs, tag) === sha);
}

/** The `version` a root `package.json` states; undefined for a text that is no JSON object or states none. */
function statedVersion(packageJson: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(packageJson);
  } catch {
    return undefined;
  }
  return isRecord(parsed) && typeof parsed.version === 'string' ? parsed.version : undefined;
}

/** Whether a release tag and a stated version are one version. Loose, as {@link sortedReleases} compares: `2024.01.05` is `2024.1.5`. */
function sameVersion(tag: string, version: string): boolean {
  return semver.valid(version, true) !== null && semver.eq(tag, version, true);
}

/** The release tags `X.Y.Z` the refs name, once each: an annotated tag is listed by its tag object and its peeled line. */
function releaseTags(refs: readonly RemoteRef[]): string[] {
  return [...new Set(refs.map((ref) => ref.ref.replace(/^refs\/tags\//, '').replace(/\^\{\}$/, '')).filter((tag) => releaseTag.test(tag)))];
}

/** The release tags the refs name with the commit each points to, newest version first. */
export function sortedReleases(refs: readonly RemoteRef[]): Array<{ tag: string; sha: string }> {
  // Loose: a tag such as 2024.01.05, which the release pattern takes, has leading zeros that a strict compare rejects.
  return releaseTags(refs)
    .sort((a, b) => semver.rcompare(a, b, true))
    .flatMap((tag) => {
      const sha = tagCommit(refs, tag);
      return sha ? [{ tag, sha }] : [];
    });
}

/**
 * The name a person knows a commit by: its release tag (`0.34.0`), else the branch whose head it is as `<branch>@<short id>`, else its
 * short id. `sha` may be abbreviated, as the live record keeps it. Without refs, the short id.
 */
export function commitName(refs: readonly RemoteRef[] | undefined, sha: string): string {
  const short = sha.slice(0, 7);
  if (!refs) return short;
  const names = (commit: string | undefined) => commit !== undefined && (commit === sha || commit.startsWith(sha) || sha.startsWith(commit));
  const tag = releaseTags(refs).find((candidate) => names(tagCommit(refs, candidate)));
  if (tag) return tag;
  const head = refs.find((ref) => ref.ref.startsWith('refs/heads/') && names(ref.sha));
  return head ? `${head.ref.slice('refs/heads/'.length)}@${short}` : short;
}

/**
 * Why a commit does not deploy where the environment deploys releases only: no release tag points to it, the default branch does not
 * contain it, or its root `package.json` states another version than the tag. The default branch alone decides what a release is: the right
 * to make a tag selects no commit, old or unreleased, as a tag deploys only a commit that states the tag's version. The commits between a
 * release and the next state that release's version, and a moved tag reaches no other.
 * @param opts.packageJson reads the commit's root `package.json`, '' without one; asked only for a commit the default branch contains
 * @returns undefined when it deploys
 */
export async function releaseRejection(opts: {
  environment: string;
  sha: string;
  refs: readonly RemoteRef[];
  onDefaultBranch: () => Promise<boolean>;
  packageJson: () => Promise<string>;
}): Promise<string | undefined> {
  const { environment, sha, refs } = opts;
  const tags = releaseTagsOf(refs, sha);
  if (tags.length === 0) return `${environment} deploys releases only: ${sha} is no release`;
  if (!(await opts.onDefaultBranch())) {
    return `${environment} deploys releases of the default branch only, which does not contain ${commitName(refs, sha)} (${sha})`;
  }
  const version = statedVersion(await opts.packageJson());
  if (version !== undefined && tags.some((tag) => sameVersion(tag, version))) return undefined;
  const states = version === undefined ? 'states no version' : `states version ${version}`;
  return `${environment} deploys a release as the version its commit states: ${tags.join(', ')} points to ${sha}, whose package.json ${states}`;
}

interface TargetQuery {
  environment: string;
  line?: EnvironmentLine;
  listRemote: (patterns: string[]) => Promise<RemoteRef[]>;
}

/** An environment that follows the releases, in a repository that has published none yet: it has nothing to deploy. */
type NoRelease = { none: 'no release yet' };

/**
 * Find an environment's target from its line, or production's default, and the repository's refs: none for an environment other than
 * production without a line, and {@link NoRelease} for one that follows the releases where the repository has none.
 */
export function resolveTarget(opts: TargetQuery & { line: EnvironmentLine }): Promise<Target | NoRelease>;
export function resolveTarget(opts: TargetQuery): Promise<Target | NoRelease | undefined>;
export async function resolveTarget(opts: TargetQuery): Promise<Target | NoRelease | undefined> {
  const retry = opts.line?.retry ?? 0;
  const of = (sha: string, source: string): Target => ({ environment: opts.environment, sha, retry, source });
  const rule = opts.line?.rule ?? defaultRule(opts.environment);
  if (!rule) return undefined;
  if (rule.kind === 'branch') {
    const head = (await opts.listRemote([`refs/heads/${rule.branch}`])).find((ref) => ref.ref === `refs/heads/${rule.branch}`);
    if (!head) throw new Error(`${opts.environment} follows branch ${rule.branch}, which the repository does not have`);
    return of(head.sha, `branch ${rule.branch}`);
  }
  if (rule.kind === 'releases') {
    const [newest] = sortedReleases(await opts.listRemote(['refs/tags/*']));
    if (!newest) return { none: 'no release yet' };
    return of(newest.sha, `release ${newest.tag}`);
  }
  if (fullCommitPattern.test(rule.ref)) return of(rule.ref, `pinned commit ${rule.ref.slice(0, 10)}`);
  const sha = tagCommit(await opts.listRemote([`refs/tags/${rule.ref}`, `refs/tags/${rule.ref}^{}`]), rule.ref);
  if (!sha) throw new Error(`${opts.environment} is pinned to release ${rule.ref}, which the repository does not have`);
  return of(sha, `pinned release ${rule.ref}`);
}

/** Parse `git ls-remote` output: `<sha>\t<ref>` per line. */
export function parseLsRemote(output: string): RemoteRef[] {
  return output
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((parts): parts is [string, string] => parts.length === 2 && fullCommitPattern.test(parts[0] ?? ''))
    .map(([sha, ref]) => ({ sha, ref }));
}
