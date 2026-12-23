// review:unreviewed

import { type AppServiceConfig, type AppServices, foldsIntoHost } from '../lib/description/schema';
import type { ComposeFile, ComposeService } from './types';

/**
 * A service's agent port, on which the machine's agent responds to the load balancer's check for it, is its own port shifted by this: it moves
 * only with that port, so a registry change moves no other service's check.
 */
export const agentPortOffset = 5000;

/** The agent's compose service, which every machine runs beside its app (agent/): the launcher starts it, and it starts the rest. */
export const agentService = 'infra-agent';

/** The agent's compose profile and bake target, which an app service takes from its slug. */
export const agentProfile = 'agent';

/**
 * The agent: on the host network, where it responds to the load balancer on each service's agent port and reads its manifest from the metadata
 * service, which responds only to a source port below 1024, so it keeps that one capability and drops the rest. It drives the host's Docker
 * daemon through its socket, reads its plan from `AGENT_DIR` (`/etc/<slug>`, set in the machine's `.env`) and the boot log read-only.
 * The machine's unit supervises it, so Docker restarts it never.
 */
function agentBlock(): ComposeService {
  return {
    image: '${REGISTRY}/infra-agent:${AGENT_TAG}',
    pull_policy: 'never',
    profiles: [agentProfile],
    restart: 'no',
    command: ['agent', '--plan', '${AGENT_DIR}/boot-plan.json'],
    network_mode: 'host',
    cap_drop: ['ALL'],
    cap_add: ['NET_BIND_SERVICE'],
    volumes: [
      '/var/run/docker.sock:/var/run/docker.sock',
      '/opt/app:/opt/app',
      '${AGENT_DIR}:${AGENT_DIR}',
      '/var/log/infra-boot.log:/var/log/infra-boot.log:ro',
    ],
  };
}

/** A service's host ports: its own and its internal listener's, each published on the same number. */
function publishedPorts(cfg: AppServiceConfig): string[] {
  return [cfg.port, ...(cfg.internalPort === undefined ? [] : [cfg.internalPort])].map((port) => `${port}:${port}`);
}

/**
 * The Compose file a machine on Scaleway runs: the app's services with their host ports published, then the agent's block. The singleVM
 * host, the `primaryRollout` service, also publishes every co-hosted service's ports for load-balancer access; split mode keeps them in the
 * shared Compose output, where nothing binds them and network policy keeps them unreachable.
 */
export function machineCompose(app: ComposeFile, appServices: AppServices): ComposeFile {
  const hostSlug = Object.entries(appServices).find(([, cfg]) => cfg.primaryRollout)?.[0];
  const coHostedPorts = Object.values(appServices).filter(foldsIntoHost).flatMap(publishedPorts);
  const services: Record<string, ComposeService> = {};
  for (const [name, block] of Object.entries(app.services)) {
    // A release companion's block is no service of the description: it publishes no port
    const cfg = Object.hasOwn(appServices, name) ? appServices[name] : undefined;
    if (!cfg) {
      services[name] = block;
      continue;
    }
    const own = publishedPorts(cfg);
    // The pools forward to the host ports directly, with no ingress hop on the machine; their check asks the machine's agent, which probes the app's own health path.
    services[name] = { ...block, ports: name === hostSlug ? [...own, ...coHostedPorts.filter((port) => !own.includes(port))] : own };
  }
  services[agentService] = agentBlock();
  return { services };
}
