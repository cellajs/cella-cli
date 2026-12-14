// review status:unreviewed

import { confirm } from '../../../utils/prompts';
import { checkMark, pc, tildeMark, warningMark } from '../utils/cli-output';
import { errorMessage } from '../utils/errors';
import { scwFetch } from './scw-fetch';

const base = 'https://api.scaleway.com/domain/v2beta1';
// The TXT record Scaleway's email names: a registration whose challenge has not resolved within 48 hours is dropped.
const challengeName = '_scaleway-challenge';
/** How long one call may take: a stalled endpoint then fails the step, where the operator runs it again. */
const requestTimeoutMs = 60_000;

interface DnsZone {
  domain: string;
  subdomain: string;
  status: 'unknown' | 'active' | 'pending' | 'error';
  message?: string | null;
  ns?: string[];
}

async function listZones(secretKey: string, projectId: string | undefined, domain: string): Promise<DnsZone[]> {
  // Cache-bust with a timestamp param and explicit no-cache headers; some
  // intermediaries seem to return stale zone status otherwise. Without a
  // projectId the listing spans every project the key can read: a zone active
  // in a sibling project (staging reusing the production apex) counts as
  // active for record management, which is org-wide by permission set.
  const projectFilter = projectId ? `project_id=${projectId}&` : '';
  const url = `${base}/dns-zones/?${projectFilter}domain=${encodeURIComponent(domain)}&page_size=100&_=${Date.now()}`;
  const res = await fetch(url, {
    headers: { 'X-Auth-Token': secretKey, 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
    cache: 'no-store',
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  if (!res.ok) throw new Error(`GET dns-zones failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { dns_zones?: DnsZone[] };
  return body.dns_zones ?? [];
}

async function registerExternal(secretKey: string, projectId: string, domain: string): Promise<{ created: boolean; alreadyInProcess: boolean }> {
  const res = await fetch(`${base}/external-domains`, {
    method: 'POST',
    headers: { 'X-Auth-Token': secretKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain, project_id: projectId }),
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  if (res.ok) return { created: true, alreadyInProcess: false };
  const text = await res.text();
  // 409 = already registered to this project; 403 "already in process" = a
  // prior registration is mid-validation (most likely awaiting the TXT
  // challenge). Both mean "registration exists, proceed to challenge step".
  if (res.status === 409) return { created: false, alreadyInProcess: false };
  if (res.status === 403 && /already in process/i.test(text)) return { created: false, alreadyInProcess: true };
  throw new Error(`POST external-domains failed: ${res.status} ${text}`);
}

function apexOf(zones: DnsZone[], domain: string): DnsZone | undefined {
  return zones.find((z) => z.domain === domain && (z.subdomain === '' || z.subdomain == null));
}

/**
 * The project's zones for `domain` and their apex, refreshed and listed again when the apex is not active. Scaleway can leave a zone
 * pending after its domain passed the ownership check, and a refresh of the zone makes it active. A refused refresh leaves the zone as listed.
 * @returns `refreshed` true once Scaleway took a refresh.
 */
async function readApex(secretKey: string, projectId: string, domain: string): Promise<{ zones: DnsZone[]; apex?: DnsZone; refreshed: boolean }> {
  const zones = await listZones(secretKey, projectId, domain);
  const apex = apexOf(zones, domain);
  if (!apex || apex.status === 'active') return { zones, apex, refreshed: false };
  try {
    await scwFetch({ secretKey }, 'POST', `${base}/dns-zones/${encodeURIComponent(domain)}/refresh`, {
      recreate_dns_zone: false,
      recreate_sub_dns_zone: false,
    });
  } catch (error) {
    console.info(`  ${tildeMark} ${pc.dim(`Scaleway refused a refresh of the zone: ${errorMessage(error).slice(0, 200)}`)}`);
    return { zones, apex, refreshed: false };
  }
  const refreshedZones = await listZones(secretKey, projectId, domain);
  return { zones: refreshedZones, apex: apexOf(refreshedZones, domain), refreshed: true };
}

export async function ensureDnsZone(opts: {
  secretKey: string;
  projectId: string;
  domain: string;
}): Promise<{ status: 'active' | 'pending' | 'skipped' }> {
  const { secretKey, projectId, domain } = opts;

  const { apex, refreshed } = await readApex(secretKey, projectId, domain);

  if (apex?.status === 'active') {
    const how = refreshed ? 'was pending until a refresh: now active' : 'already active on Scaleway';
    console.info(`  ${tildeMark} DNS zone ${pc.cyan(domain)} ${how}`);
    return { status: 'active' };
  }

  // Org-shared apex: another project (production) already runs the zone. Never
  // re-register it; record management only needs org-wide DNS permission.
  const orgApex = apexOf(await listZones(secretKey, undefined, domain), domain);
  if (orgApex?.status === 'active') {
    console.info(`  ${tildeMark} DNS zone ${pc.cyan(domain)} is active in a sibling project: reusing it (org-shared zone)`);
    return { status: 'active' };
  }

  if (!apex) {
    console.info(`  ${tildeMark} Registering ${pc.cyan(domain)} as an external domain on Scaleway DNS…`);
    const reg = await registerExternal(secretKey, projectId, domain);
    if (reg.alreadyInProcess) {
      console.info(`  ${tildeMark} Existing registration is awaiting ownership verification.`);
    }
  }

  console.info(`\n  ${warningMark} ${pc.bold(`DNS zone ${domain} is pending ownership verification.`)}`);
  console.info('  Scaleway has sent an email with the exact records to add at your current DNS provider');
  console.info(`  (TXT ${pc.cyan(`${challengeName}.${domain}`)} + apex NS delegation). Follow that email,`);
  console.info(`  or manage the domain at ${pc.underline('https://console.scaleway.com/domains/external')}.`);
  console.info('  A second email will arrive once ownership is validated: then recheck below.\n');

  while (true) {
    const action = await confirm({ message: 'Recheck DNS zone status now? (No = skip and continue)', default: true });
    if (!action) {
      console.info(`  ${warningMark} Skipped. Pulumi will fail on DNS records until validation completes: re-run pnpm cella infra to retry.`);
      return { status: 'skipped' };
    }
    const { zones: freshZones, apex: fresh } = await readApex(secretKey, projectId, domain);
    if (fresh?.status === 'active') {
      console.info(`  ${checkMark} DNS zone ${pc.cyan(domain)} is active`);
      return { status: 'active' };
    }
    console.info(`  ${tildeMark} Still ${pc.yellow(fresh?.status ?? 'pending')}${fresh?.message ? `: ${fresh.message}` : ''}`);
    if (process.env.SCW_DEBUG === '1') {
      console.info(`  ${tildeMark} Raw zones matching ${domain}:`);
      console.info(`     ${pc.dim(JSON.stringify(freshZones, null, 2))}`);
    }
  }
}
