// review:unreviewed

import type { ComposeFile, ComposeService } from '../compose/types';
import { type MachineRole, startServicesOf } from '../lib/machine-roles';

/** The Compose service of the host's Postgres. */
export const dbService = 'db';
/** The Compose service of the host's Caddy ingress, the one service that publishes a port. */
export const ingressService = 'ingress';

/** The images of the blocks the host adds beside the app, each by digest. */
export interface HostImages {
  postgres: string;
  caddy: string;
}

const hostVolumes = ['db-data', 'db-tls', 'ingress-data', 'ingress-config'];

/** Postgres with logical replication for cdc and TLS from the certificate in `db-tls`. Docker's default capabilities stay: the image's entrypoint changes owner and user. */
function dbBlock(image: string): ComposeService {
  const settings = [
    'wal_level=logical',
    'max_wal_senders=10',
    'max_replication_slots=10',
    'max_slot_wal_keep_size=2GB',
    'ssl=on',
    'ssl_cert_file=/tls/server.crt',
    'ssl_key_file=/tls/server.key',
  ];
  return {
    image,
    pull_policy: 'missing',
    profiles: [dbService],
    restart: 'unless-stopped',
    command: ['postgres', ...settings.flatMap((setting) => ['-c', setting])],
    volumes: ['db-data:/var/lib/postgresql/data', 'db-tls:/tls'],
    stop_grace_period: '60s',
    env_file: ['db.env'],
    // Over TCP: the server the image runs while it initialises listens on the socket alone, and the setup must wait for the real one.
    healthcheck: { test: ['CMD-SHELL', 'pg_isready -h 127.0.0.1 -U postgres'], interval: '5s', timeout: '5s', retries: 3, start_period: '30s' },
  };
}

/**
 * Caddy on the host's ports 80 and 443. Inside the project the app's public host names are the ingress: a container that calls the app's
 * own address, as the API's health probe of another service does, reaches it whether or not the router sends the public address back in.
 */
function ingressBlock(image: string, hosts: readonly string[]): ComposeService {
  return {
    image,
    pull_policy: 'missing',
    profiles: [ingressService],
    restart: 'unless-stopped',
    cap_drop: ['ALL'],
    cap_add: ['NET_BIND_SERVICE'],
    security_opt: ['no-new-privileges:true'],
    volumes: ['./ingress/Caddyfile:/etc/caddy/Caddyfile:ro', 'ingress-data:/data', 'ingress-config:/config'],
    ports: ['80:80', '443:443'],
    networks: { default: { aliases: hosts } },
  };
}

/**
 * The host's Compose file: each app block some role starts, loading its role's env files, then the database and the ingress.
 * A block no role starts, such as a service the host process carries under singleVM, is left out.
 * @param hosts the app's public host names, which the ingress serves
 */
export function hostCompose(app: ComposeFile, roles: readonly MachineRole[], images: HostImages, hosts: readonly string[]): ComposeFile {
  const roleByProfile = new Map(roles.flatMap((role) => startServicesOf(role).map((slug) => [slug, role.role] as const)));
  const services: Record<string, ComposeService> = {};
  for (const [name, block] of Object.entries(app.services)) {
    const role = block.profiles.map((profile) => roleByProfile.get(profile)).find((found) => found !== undefined);
    if (role === undefined) continue;
    // `.env` becomes `<role>.env` and `.env.runtime` becomes `<role>.env.runtime`.
    const envFile = block.env_file?.map((file) => (typeof file === 'string' ? `${role}${file}` : { ...file, path: `${role}${file.path}` }));
    services[name] = envFile ? { ...block, env_file: envFile } : block;
  }
  services[dbService] = dbBlock(images.postgres);
  services[ingressService] = ingressBlock(images.caddy, hosts);
  return { services, volumes: hostVolumes };
}
