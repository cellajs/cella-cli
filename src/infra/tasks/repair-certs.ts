// review status:unreviewed

import { execFile } from 'node:child_process';
import { type ScwAuth, scwErrorStatus, scwFetch, scwSend } from '../lib/scaleway/scw-fetch';
import { infraDir } from '../lib/utils/paths';

const certType = 'scaleway:loadbalancers/certificate:Certificate';

export interface StateCert {
  urn: string;
  /** Scaleway resource id: `<zone>/<uuid>`. */
  id: string;
}

export type LiveCertStatus = { status: string; statusDetails?: string } | 'missing';

export interface CertRepair {
  urn: string;
  zone: string;
  certId: string;
  deleteLive: boolean;
  reason: string;
}

/** Pure planning core: which certs to repair, given state entries and live status. */
export function planCertRepairs(stateCerts: StateCert[], liveById: Map<string, LiveCertStatus>): CertRepair[] {
  const repairs: CertRepair[] = [];
  for (const cert of stateCerts) {
    const [zone, certId] = cert.id.split('/');
    if (!zone || !certId) continue;
    const live = liveById.get(cert.id);
    if (live === 'missing') {
      repairs.push({
        urn: cert.urn,
        zone,
        certId,
        deleteLive: false,
        reason: 'live certificate gone; pruning stale state entry',
      });
      continue;
    }
    if (live && live.status === 'error') {
      repairs.push({
        urn: cert.urn,
        zone,
        certId,
        deleteLive: true,
        reason: `status=error${live.statusDetails ? ` (${live.statusDetails})` : ''}`,
      });
    }
  }
  return repairs;
}

/** Run `pulumi` in the infra folder as a child the event loop waits for, so the stack lease keeps renewing while it runs. */
function pulumi(env: NodeJS.ProcessEnv, args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile('pulumi', args, { cwd: infraDir, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ status: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr });
    });
  });
}

/** Certificates currently in the stack's Pulumi state. */
async function certsInState(env: NodeJS.ProcessEnv, stack: string): Promise<StateCert[]> {
  const result = await pulumi(env, ['stack', 'export', '--stack', stack]);
  if (result.status !== 0) throw new Error(`pulumi stack export failed: ${result.stderr}`);
  const deployment = JSON.parse(result.stdout) as {
    deployment?: { resources?: Array<{ urn: string; type: string; id?: string }> };
  };
  return (deployment.deployment?.resources ?? [])
    .filter((resource) => resource.type === certType && resource.id)
    .map((resource) => ({ urn: resource.urn, id: resource.id! }));
}

async function liveStatus(auth: ScwAuth, id: string): Promise<LiveCertStatus> {
  const [zone, certId] = id.split('/');
  try {
    const cert = await scwFetch<{ status: string; status_details?: string }>(
      auth,
      'GET',
      `https://api.scaleway.com/lb/v1/zones/${zone}/certificates/${certId}`,
    );
    return { status: cert.status, statusDetails: cert.status_details };
  } catch (error) {
    if (scwErrorStatus(error) === 404) return 'missing';
    throw error;
  }
}

/**
 * Clear the stack's errored load balancer certificates before an apply: each leaves the state, and an errored one leaves Scaleway too, so
 * the `up` makes it anew behind its DNS gate. A certificate the state keeps for a dependent stays, in the state and live.
 * @param env the provider env of the stack, which `pulumi` reads the backend from
 * @throws when the state cannot be exported or Scaleway does not answer
 */
export async function repairCerts(env: NodeJS.ProcessEnv, stack: string, auth: ScwAuth): Promise<void> {
  const stateCerts = await certsInState(env, stack);
  const liveById = new Map<string, LiveCertStatus>();
  for (const cert of stateCerts) liveById.set(cert.id, await liveStatus(auth, cert.id));

  const repairs = planCertRepairs(stateCerts, liveById);
  if (repairs.length === 0) {
    console.info(`repair-certs: ${stateCerts.length} certificate(s) in state, none errored: nothing to repair.`);
    return;
  }

  for (const repair of repairs) {
    console.info(`repair-certs: ${repair.certId}: ${repair.reason}`);
    const stateDelete = await pulumi(env, ['state', 'delete', repair.urn, '--stack', stack, '--yes']);
    if (stateDelete.status !== 0) {
      // A dependent (attached frontend) still references it: leave the live
      // object alone too: never delete TLS material something may serve.
      console.warn(
        `repair-certs: state delete refused for ${repair.urn} (${stateDelete.stderr.trim().slice(0, 300)}): skipping live delete; resolve the dependent first.`,
      );
      continue;
    }
    if (repair.deleteLive) {
      await scwSend(auth, 'DELETE', `https://api.scaleway.com/lb/v1/zones/${repair.zone}/certificates/${repair.certId}`);
      console.info(`repair-certs: deleted errored certificate ${repair.certId}; the apply recreates it behind the DNS gate.`);
    }
  }
}
