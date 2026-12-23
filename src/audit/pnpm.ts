// review:unreviewed

import { runPnpm } from '../utils/pnpm';

/** Severity levels, most severe first. */
export const severities = ['critical', 'high', 'moderate', 'low', 'info'] as const;

export type VulnerabilitySeverity = (typeof severities)[number];

/**
 * The most severe of `found`.
 * @throws when `found` holds no severity
 */
export function worstSeverity(found: VulnerabilitySeverity[]): VulnerabilitySeverity {
  const worst = severities.find((severity) => found.includes(severity));
  if (!worst) throw new Error(`no severity to rank in [${found.join(', ')}]`);
  return worst;
}

/** What a published package asks of the packages it runs with. */
export interface DependencyRanges {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** One package in `pnpm -r outdated --json --long`. */
export interface OutdatedPackage {
  /** Missing for a dependency that is not installed. */
  current?: string;
  latest: string;
  dependencyType: 'dependencies' | 'devDependencies';
  dependentPackages: Array<{ name: string; location: string }>;
  latestManifest?: { repository?: { url?: string } } & DependencyRanges;
}

/** Audit result from pnpm audit --json */
export interface AuditResult {
  advisories: Record<string, AuditAdvisory>;
}

interface AuditAdvisory {
  id: number;
  module_name: string;
  severity: VulnerabilitySeverity;
  vulnerable_versions: string;
  url: string;
  github_advisory_id?: string;
  findings: Array<{ version: string; paths: string[] }>;
}

/**
 * Runs a pnpm command and parses its JSON stdout. The exit code is not checked: pnpm exits non-zero
 * when it finds outdated packages or vulnerabilities, which is expected output, not an error. Only
 * errors are logged: pnpm prints warnings, such as a Node version outside `engines`, on stdout ahead
 * of the JSON. Returns null for empty or unparsable output; never throws.
 */
export async function runPnpmJson(args: string[], cwd: string): Promise<unknown> {
  try {
    return JSON.parse((await runPnpm([...args, '--loglevel=error'], cwd)).stdout);
  } catch {
    return null;
  }
}

/**
 * Parsed `pnpm audit --json`; null when the audit could not run. A clean audit is a result with
 * no advisories. A caller then tells "nothing found" from "no result".
 */
export async function runPnpmAudit(cwd: string): Promise<AuditResult | null> {
  const result = (await runPnpmJson(['audit', '--json'], cwd)) as Partial<AuditResult> | null;
  if (!result || typeof result.advisories !== 'object' || result.advisories === null) return null;
  return result as AuditResult;
}

/**
 * Publish time per version of a package, as its registry lists them, next to `created` and
 * `modified` keys; null when it does not respond, or when `name` starts with `-` and would pass as an option.
 */
export async function fetchPublishTimes(name: string, cwd: string): Promise<Record<string, string> | null> {
  if (name.startsWith('-')) return null;
  const times = await runPnpmJson(['view', name, 'time', '--json'], cwd);
  // A failed lookup still prints JSON, as `{ "error": … }`.
  return times && typeof times === 'object' && !('error' in times) ? (times as Record<string, string>) : null;
}
