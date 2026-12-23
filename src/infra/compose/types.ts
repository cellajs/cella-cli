// review:unreviewed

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
  /** `host` for the agent a machine on Scaleway adds, which responds to health checks on the machine's own addresses and reads the metadata service. */
  network_mode?: 'host';
  cap_add?: readonly string[];
  cap_drop?: readonly string[];
  security_opt?: readonly string[];
  volumes?: readonly string[];
  /** Host ports, which the placement publishes; an app block as assembled carries none. */
  ports?: readonly string[];
  /** Names the service is reachable by on the project's network beside its own. */
  networks?: { default: { aliases: readonly string[] } };
  stop_grace_period?: string;
  /** `.env` first; the agent fetches `.env.runtime` at its boot, so Compose loads the file before it exists without a rejection. */
  env_file?: readonly (string | { path: string; required: false })[];
  environment?: Readonly<Record<string, string>>;
  healthcheck?: HealthCheck;
}

/** A Compose file: the app's services alone, or with the blocks and ports a placement adds. */
export interface ComposeFile {
  services: Readonly<Record<string, ComposeService>>;
  /** Named volumes, which Docker creates and owns. */
  volumes?: readonly string[];
}
