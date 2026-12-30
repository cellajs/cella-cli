// review:unreviewed

import * as pulumi from '@pulumi/pulumi';

/** Resolvers polled for propagation; both must return the LB IP. */
const publicResolvers = ['8.8.8.8', '1.1.1.1'];

const dnsTimeoutMs = 300_000;
const certTimeoutMs = 600_000;
const pollIntervalMs = 5_000;

// Pulumi stores each `create` as text and runs it apart from this file, so `create` imports its Node modules itself. The build renames a
// `sleep` imported at the top to `setTimeout`, which is the global callback timer where the text runs.

interface DnsGateState {
  fqdn: string;
  expectedIp: string;
}

const dnsPropagationProvider: pulumi.dynamic.ResourceProvider = {
  async create(inputs: DnsGateState) {
    const { Resolver } = await import('node:dns/promises');
    const { setTimeout: sleep } = await import('node:timers/promises');
    const deadline = Date.now() + dnsTimeoutMs;
    let lastSeen = 'no addresses yet';
    while (Date.now() < deadline) {
      const addressesPerResolver = await Promise.all(
        publicResolvers.map(async (server) => {
          const resolver = new Resolver({ timeout: 3_000, tries: 1 });
          resolver.setServers([server]);
          return resolver.resolve4(inputs.fqdn).catch(() => [] as string[]);
        }),
      );
      if (addressesPerResolver.every((addresses) => addresses.includes(inputs.expectedIp))) {
        return { id: `${inputs.fqdn}=${inputs.expectedIp}`, outs: inputs };
      }
      lastSeen = publicResolvers.map((server, i) => `${server}→[${addressesPerResolver[i]!.join(',') || 'NXDOMAIN'}]`).join(' ');
      await sleep(pollIntervalMs);
    }
    throw new Error(
      `DNS for ${inputs.fqdn} did not propagate to ${inputs.expectedIp} within ${dnsTimeoutMs / 1000}s (${lastSeen}): certificates were NOT requested against stale DNS; re-run the deploy once the record resolves.`,
    );
  },
};

/** Blocks until `fqdn` resolves to `expectedIp` on public resolvers. Create-only. */
export class DnsPropagationGate extends pulumi.dynamic.Resource {
  constructor(name: string, args: { fqdn: pulumi.Input<string>; expectedIp: pulumi.Input<string> }, opts?: pulumi.CustomResourceOptions) {
    super(dnsPropagationProvider, name, args, opts);
  }
}

interface CertGateState {
  /** Pulumi resource id of the certificate: `<zone>/<uuid>`. */
  certificateId: string;
}

const certReadyProvider: pulumi.dynamic.ResourceProvider = {
  async create(inputs: CertGateState) {
    const { setTimeout: sleep } = await import('node:timers/promises');
    const [zone, certId] = inputs.certificateId.split('/');
    if (!zone || !certId) throw new Error(`CertReadyGate: certificate id '${inputs.certificateId}' is not '<zone>/<uuid>'`);
    const secretKey = process.env.SCW_SECRET_KEY;
    if (!secretKey) throw new Error('CertReadyGate: SCW_SECRET_KEY is not set in the deploy environment');
    const deadline = Date.now() + certTimeoutMs;
    while (true) {
      const res = await fetch(`https://api.scaleway.com/lb/v1/zones/${zone}/certificates/${certId}`, { headers: { 'X-Auth-Token': secretKey } });
      if (!res.ok) throw new Error(`CertReadyGate: GET certificate ${certId} → ${res.status}: ${await res.text()}`);
      const cert = (await res.json()) as { status: string; status_details?: string };
      if (cert.status === 'ready') return { id: certId, outs: inputs };
      if (cert.status === 'error') {
        throw new Error(
          `certificate issuance failed${cert.status_details ? `: ${cert.status_details}` : ''}, fix the cause (usually DNS), then apply again: the apply removes the errored cert first (tasks/repair-certs.ts).`,
        );
      }
      if (Date.now() >= deadline) {
        throw new Error(`CertReadyGate: certificate ${certId} still '${cert.status}' after ${certTimeoutMs / 1000}s`);
      }
      await sleep(pollIntervalMs);
    }
  },
};

/** Blocks until the LB certificate is `ready`; fails the deploy AT the cert
 *  (with the ACME detail) when issuance errored. Create-only. */
export class CertReadyGate extends pulumi.dynamic.Resource {
  constructor(name: string, args: { certificateId: pulumi.Input<string> }, opts?: pulumi.CustomResourceOptions) {
    super(certReadyProvider, name, args, opts);
  }
}
