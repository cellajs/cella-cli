// review:unreviewed

import { readFileSync } from 'node:fs';
import { type ComponentIssue, componentSeverity, formatComponentIssues, unhealthyComponents } from '../lib/health-components';
import { healthContract } from '../lib/health-contract';
import { type HttpGet, type HttpResponse, httpGet, isHealthy } from '../lib/health-probes';
import { errorMessage } from '../lib/utils/errors';
import { pollUntil } from '../lib/utils/retry';
import { importMapSources } from './frontend-assets';

/** The hashed scripts a page starts with (e.g. /assets/app-abc123.js): the first can be a library chunk every release shares. */
function extractEntryAssets(html: string): string[] {
  return [...html.matchAll(/src="([^"]*assets\/[^"]+\.js)"/g)].map((match) => match[1]);
}

/** Response headers the frontend Caddy layer must inject, compared case-insensitively. A missing one means the Caddyfile regressed or the request bypassed Caddy. */
export const securityHeaders = [
  'Content-Security-Policy',
  'Strict-Transport-Security',
  'X-Frame-Options',
  'X-Content-Type-Options',
  'Referrer-Policy',
  'Permissions-Policy',
  'Cross-Origin-Opener-Policy',
] as const;

/** True when the body looks like an HTML document (SPA fallback served index.html). */
function isHtmlDocument(body: string): boolean {
  return /<html/i.test(body);
}

/** Header names from `securityHeaders` that are absent from the response. */
export function missingSecurityHeaders(headers: Headers): string[] {
  return securityHeaders.filter((h) => headers.get(h) === null);
}

/**
 * Component-health retry budget: 120s, which outlasts the ~2 minutes a `cdc` can stay non-healthy after a switch. The old CDC frees its replication
 * slot only when its machine is deleted (and PostgreSQL notices, up to a minute later), and the new CDC's WebSocket reconnect backs off up to 30s.
 */
const componentsRetryAttempts = 15;
const componentsRetryDelayMs = 8_000;

/** `warn` is a line in the run's log and keeps the run deployed; only `fail` fails the deploy. */
type SmokeStatus = 'ok' | 'warn' | 'fail';

interface SmokeResult {
  name: string;
  status: SmokeStatus;
  detail?: string;
}

type Verdict = { status: SmokeStatus; detail?: string };

/** Pass/fail verdict for the binary checks. */
const verdict = (ok: boolean, detail: string): Verdict => ({ status: ok ? 'ok' : 'fail', detail });

/**
 * Run all smoke checks against the release `step` names, collecting every result (no short-circuit). The default route's index.html is
 * read once, for the four checks that read it.
 */
export async function runSmoke(step: SmokeStep, get: HttpGet): Promise<SmokeResult[]> {
  const { defaultRouteUrl, primaryUrl } = smokeTargets(step);
  const expectedAssets = resolveExpectedAssets(step.dist);
  const expectedSha = step.sha;
  const results: SmokeResult[] = [];
  let index: Promise<HttpResponse> | undefined;
  const readIndex = () => {
    index ??= get(`${defaultRouteUrl}/`);
    return index;
  };

  // The wrapper owns the try/catch and result collection, so no check can short-circuit the rest.
  const check = async (name: string, fn: () => Promise<Verdict>): Promise<void> => {
    try {
      const { status, detail } = await fn();
      results.push(status === 'ok' ? { name, status } : { name, status, detail });
    } catch (err) {
      results.push({ name, status: 'fail', detail: errorMessage(err) });
    }
  };

  // Require the exact local entry hashes when available, otherwise any hashed entry asset. Skipped with the SPA and header checks when no default-route service exists.
  if (defaultRouteUrl)
    await check(expectedAssets.length ? 'index.html references freshly built bundle' : 'index.html references hashed asset', async () => {
      const res = await readIndex();
      const served = extractEntryAssets(res.body);
      const absent = expectedAssets.filter((asset) => !served.includes(asset));
      // Detail mirrors the branch that failed: a bad status, or a 200 whose HTML lacks an expected hashed entry asset.
      const detail = !res.ok
        ? `status=${res.status}`
        : absent.length
          ? `served does not reference ${absent.join(', ')}`
          : 'no hashed entry asset found in served index.html';
      return verdict(res.ok && served.length > 0 && absent.length === 0, detail);
    });

  // A chunk the bucket lost returns the SPA fallback or a 404, while index.html still names it.
  if (defaultRouteUrl)
    await check('entry scripts load', async () => {
      const entries = extractEntryAssets((await readIndex()).body);
      if (!entries.length) return verdict(false, 'no hashed entry asset found in served index.html');
      const responses = await Promise.all(entries.map(async (entry) => ({ entry, res: await get(new URL(entry, `${defaultRouteUrl}/`).href) })));
      const lost = responses.filter(({ res }) => !res.ok || isHtmlDocument(res.body));
      return verdict(lost.length === 0, lost.map(({ entry, res }) => `${entry}: status=${res.status}`).join(', '));
    });

  await check('primary /openapi.json reachable', async () => {
    const res = await get(`${primaryUrl}/openapi.json`);
    return verdict(res.ok, `status=${res.status}`);
  });

  // Internal-only services have no healthUrl and are covered by the aggregate primary health.
  const publicServices = step.services.filter((service) => service.healthUrl);
  for (const service of publicServices) {
    await check(`${service.service} reports deployed SHA`, async () => {
      const res = await get(`${service.healthUrl}${healthContract.path}`);
      const version = res.headers.get(healthContract.versionHeader) ?? undefined;
      const healthy = isHealthy({ status: res.status, version }, expectedSha);
      return verdict(healthy, `served=${version ?? '<missing>'} expected=${expectedSha}`);
    });
  }

  if (defaultRouteUrl)
    await check('SPA fallback returns HTML', async () => {
      const res = await get(`${defaultRouteUrl}/__smoke_${Date.now()}`);
      return verdict(res.ok && isHtmlDocument(res.body), `status=${res.status}`);
    });

  if (defaultRouteUrl)
    await check('security headers present', async () => {
      const res = await readIndex();
      const missing = missingSecurityHeaders(res.headers);
      return verdict(missing.length === 0, `missing: ${missing.join(', ')}`);
    });

  // A policy that leaves out the import map's hash blocks that inline script, and the page stays blank.
  if (defaultRouteUrl)
    await check("index.html's policy allows its import map", async () => {
      const res = await readIndex();
      const directives = (res.headers.get('Content-Security-Policy') ?? '').split(';').map((directive) => directive.trim().split(/\s+/));
      const scriptSrc = directives.find(([name]) => name === 'script-src') ?? [];
      const blocked = (importMapSources(res.body)?.split(' ') ?? []).filter((source) => !scriptSrc.includes(source));
      return verdict(blocked.length === 0, `script-src lacks ${blocked.join(' ')}`);
    });

  if (defaultRouteUrl && step.apex) {
    const apexUrl = step.apex;
    await check('apex redirects to the app host', async () => {
      const path = `/__smoke_${Date.now()}?q=1`;
      const res = await get(`${apexUrl}${path}`, { redirect: 'manual' });
      const location = res.headers.get('location');
      const redirected = res.status >= 300 && res.status < 400 && location === `${defaultRouteUrl}${path}`;
      return verdict(redirected, `status=${res.status} location=${location ?? '<missing>'}`);
    });
  }

  // Retry aggregate health across one CDC reconnect interval after the switches: the first clean read passes and the
  // budget absorbs transient issues. What is still wrong when it runs out decides the verdict through
  // componentSeverity: only-degraded warns (slow, not down), anything unhealthy fails.
  await check('primary components healthy', async () => {
    let lastDetail = 'no response';
    let lastIssues: ComponentIssue[] | undefined;
    const healthy = await pollUntil(
      async () => {
        lastIssues = undefined;
        try {
          // The aggregate returns 503 with the same JSON body when a component is unhealthy, so the body is read regardless of status.
          const res = await get(`${primaryUrl}${healthContract.path}?depth=full`);
          const issues = unhealthyComponents(res.body);
          if (issues.length === 0 && res.ok) return true;
          lastIssues = issues;
          lastDetail = issues.length ? formatComponentIssues(issues) : `status=${res.status}`;
        } catch (err) {
          lastDetail = errorMessage(err);
        }
        return undefined;
      },
      { attempts: componentsRetryAttempts, intervalMs: componentsRetryDelayMs },
    );
    if (healthy === true) return { status: 'ok' };
    const status: SmokeStatus = lastIssues?.length && componentSeverity(lastIssues) === 'warn' ? 'warn' : 'fail';
    return { status, detail: lastDetail };
  });

  return results;
}

/** What the deploy hands its smoke step. */
export interface SmokeStep {
  sha: string;
  /** Enabled services, as deploy-env's enabledServices lists them; public services carry healthUrl, internal-only services none. */
  services: Array<{ service: string; healthUrl?: string; publicUrl?: string; lbRoute?: string }>;
  /** The service that owns the aggregate health and OpenAPI checks; without one the first non-default-route service with a health URL stands in. */
  primary?: string;
  /** Path to the freshly built local index.html for deriving the expected bundle hash. */
  dist?: string;
  /** The zone apex the load balancer redirects to the app host. */
  apex?: string;
}

/** The URLs the checks probe, by role and not by name: the default-route service owns the browser checks, the primary one the rest. */
export function smokeTargets({ services, primary }: Pick<SmokeStep, 'services' | 'primary'>): { defaultRouteUrl?: string; primaryUrl: string } {
  const defaultRouteUrl = services.find((service) => service.lbRoute === 'default')?.publicUrl;
  const primaryRow = primary
    ? services.find((service) => service.service === primary)
    : services.find((service) => service.healthUrl && service.lbRoute !== 'default');
  const primaryUrl = primaryRow?.publicUrl;
  if (!primaryUrl) throw new Error(`smoke: no public URL for the primary service${primary ? ` '${primary}'` : ''}`);
  return { ...(defaultRouteUrl ? { defaultRouteUrl } : {}), primaryUrl };
}

/**
 * Resolve the expected hashed entry assets from the freshly built local bundle, none without one.
 * A provided-but-unreadable `dist` is a hard failure: a wrong path or cwd must not turn the bundle check into a no-op.
 */
function resolveExpectedAssets(dist: string | undefined): string[] {
  if (!dist) return [];
  let html: string;
  try {
    html = readFileSync(dist, 'utf-8');
  } catch (err) {
    throw new Error(
      `Could not read ${dist}: ${errorMessage(err)}. The local bundle is required to verify the served bundle; check the path and the working directory.`,
    );
  }
  const expectedAssets = extractEntryAssets(html);
  if (expectedAssets.length) console.info(`Expecting served index.html to reference: ${expectedAssets.join(', ')}`);
  else console.warn(`! No hashed entry asset found in ${dist}; falling back to "references some hashed asset"`);
  return expectedAssets;
}

/** The deploy's last step: every smoke check against the release that serves; throws when one fails, and a warning only logs. */
export async function smokeTest(step: SmokeStep): Promise<void> {
  const results = await runSmoke(step, (url, init) => httpGet(url, 10_000, init));

  for (const r of results) {
    const line = `${r.name}${r.detail ? `: ${r.detail}` : ''}`;
    if (r.status === 'ok') console.info(`✓ ${r.name}`);
    else if (r.status === 'warn') console.warn(`! ${line}`);
    else console.error(`✗ ${line}`);
  }

  // A run has no yellow outcome: a warning is a deployed run carrying a line in its log, so only failures throw.
  const warned = results.filter((r) => r.status === 'warn');
  if (warned.length > 0) console.warn(`${warned.length} smoke check(s) warned (degraded components); deploy is not blocked`);
  const failed = results.filter((r) => r.status === 'fail');
  if (failed.length > 0) throw new Error(`${failed.length} smoke check(s) failed`);
}
