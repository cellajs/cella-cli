// review status:unreviewed

import type { AppServiceConfig } from '../lib/description/schema';

/**
 * Deployment metadata for one logical service, carried as the Compose `x-service` extension.
 * `lib/services.ts` derives the registry; removing a block removes all deployment resources.
 * Members mirror {@link AppServiceConfig}, which documents them in full.
 */
export interface ServiceMeta {
  /** Canonical service identifier: compose profile, release SHA key, and machine role. May differ from the YAML block name for slot-based services. */
  slug: string;
  /** The service's port: its pools forward to it, and the agent probes its health path there. */
  healthPort: number;
  /** Whether a one-shot release companion runs before this service starts on a new machine (derived from `release`). */
  runRelease: boolean;
  /** This service's role switches first, as the primary, and under singleVM its machine is the host. At most one enabled service may set this. */
  primaryRollout?: boolean;
  /** `start-first` for LB-exposed services; `stop-first` for the singleton-slot cdc worker. */
  replacementStrategy: AppServiceConfig['replacementStrategy'];
  /** How the old machine drains off the LB. Omit for the LB-less `stop-first` worker. */
  drainPolicy?: AppServiceConfig['drainPolicy'];
  /** Drain window (seconds) a draining machine keeps its connections after its check turned red; 0 for none. */
  drainSeconds: number;
  /** Public LB exposure; absent = internal-only. */
  lbRoute?: AppServiceConfig['lbRoute'];
  /** Long-lived LB timeouts (1h server/tunnel) for WebSocket services. */
  lbWebsockets?: boolean;
  /** Port of the service's internal listener, reached only through the private ACL-guarded LB frontend (a stable address that follows every switch). */
  internalPort?: number;
  /** Service whose image this one reuses (mcp reuses backend); no own image built. */
  reusesImageOf?: string;
  /** Dockerfile path for services that build their own image. Omit when `reusesImageOf` is set. */
  dockerfile?: string;
  /** Build stage (`docker build --target`) within `dockerfile` for multi-target files. Omit for single-target files. */
  target?: string;
  /** Under `appConfig.singleVM`, this service runs in-process on the host machine. */
  coHosted?: boolean;
  /** Under `appConfig.singleVM`, `'host'` runs this service as a second container on the host machine. */
  placement?: AppServiceConfig['placement'];
  /** Per-service machine type. Required: every service declares its own. */
  instanceType: AppServiceConfig['instanceType'];
  /** This service signs S3 requests with the uploads key, which its env file carries. */
  s3Access?: boolean;
  /** Deploy-time env bindings resolved into a machine's static env; see {@link AppServiceConfig.bindings}. */
  bindings?: Readonly<Record<string, string>>;
}

export interface HealthCheck {
  test: readonly string[];
  interval: string;
  timeout: string;
  retries: number;
  start_period: string;
}

export interface ComposeService {
  image: string;
  /**
   * `never`: a machine runs only the images it loaded from the release's archives, and never reaches a registry. `missing`: a host pulls
   * an image from a public registry once.
   */
  pull_policy: 'never' | 'missing';
  profiles: readonly string[];
  /** The release companion the app starts after, once it exited 0. */
  depends_on?: Readonly<Record<string, { condition: 'service_completed_successfully' }>>;
  restart: 'unless-stopped' | 'no';
  command?: readonly string[];
  /** `host` for the agent a machine on Scaleway adds, which answers health checks on the machine's own addresses and reads the metadata service. */
  network_mode?: 'host';
  cap_add?: readonly string[];
  cap_drop?: readonly string[];
  security_opt?: readonly string[];
  volumes?: readonly string[];
  /** Host ports, which the placement publishes; an app block as assembled carries none. */
  ports?: readonly string[];
  /** Names the service answers to on the project's network beside its own. */
  networks?: { default: { aliases: readonly string[] } };
  stop_grace_period?: string;
  /** `.env` first; the agent fetches `.env.runtime` at its boot, so Compose loads the file before it exists without a refusal. */
  env_file?: readonly (string | { path: string; required: false })[];
  environment?: Readonly<Record<string, string>>;
  healthcheck?: HealthCheck;
  /** Deploy metadata; presence marks a logical service. */
  'x-service'?: ServiceMeta;
}

/** A Compose file: the app's services alone, or with the blocks and ports a placement adds. */
export interface ComposeFile {
  services: Readonly<Record<string, ComposeService>>;
  /** Named volumes, which Docker creates and owns. */
  volumes?: readonly string[];
}
