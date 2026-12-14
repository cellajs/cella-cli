// review status:unreviewed

import { type MachineRole, startServicesOf } from '../lib/machine-roles';

/** A route of the host's ingress. */
export interface IngressRoute {
  /** The path prefix; undefined for the default route. */
  prefix?: string;
  /** `<compose service>:<port>`. */
  upstream: string;
}

/**
 * The ingress routes of the roles' public pools. A pool's service the role carries in its own process under singleVM is reached through
 * the role's container.
 * @param pathPrefixes the app stage's: the path of each `lbRoute: path` service, by its slug
 */
export function ingressRoutes(roles: readonly MachineRole[], pathPrefixes: ReadonlyMap<string, string>): IngressRoute[] {
  return roles.flatMap((role) => {
    const started = startServicesOf(role);
    return role.pools.flatMap((pool): IngressRoute[] => {
      if (pool.key !== pool.service) return [];
      const service = role.services.find((candidate) => candidate.slug === pool.service);
      if (!service?.lbRoute) return [];
      const upstream = `${started.includes(pool.service) ? pool.service : role.role}:${pool.port}`;
      return [service.lbRoute === 'default' ? { upstream } : { prefix: pathPrefixes.get(service.slug), upstream }];
    });
  });
}

/** A named matcher's name for a prefix: `/api` is `api`. */
const matcherName = (prefix: string): string => prefix.slice(1).replace(/[^A-Za-z0-9_-]/g, '_');

/**
 * The ingress's Caddyfile: one site for the hosts, each prefix route ahead of the default one. A longer prefix goes first, as Caddy tries
 * the `handle` blocks of named matchers in the order they are written.
 * @throws when two routes share a prefix or two are the default
 */
export function ingressCaddyfile(hosts: readonly string[], routes: readonly IngressRoute[]): string {
  const prefixed = routes.filter((route) => route.prefix !== undefined);
  const defaults = routes.filter((route) => route.prefix === undefined);
  const prefixes = prefixed.map((route) => route.prefix);
  const shared = prefixes.find((prefix, index) => prefixes.indexOf(prefix) !== index);
  if (shared !== undefined) throw new Error(`ingress: two routes share the prefix ${shared}`);
  if (defaults.length > 1) throw new Error(`ingress: two routes are the default (${defaults.map((route) => route.upstream).join(', ')})`);

  const blocks = prefixed
    .toSorted((a, b) => (b.prefix?.length ?? 0) - (a.prefix?.length ?? 0))
    .map(({ prefix = '', upstream }) => {
      const name = matcherName(prefix);
      // `path <prefix>*` keeps the prefix in the proxied path, as the load balancer's matchPathBegin does.
      return `\t@${name} path ${prefix}*\n\thandle @${name} {\n\t\treverse_proxy ${upstream}\n\t}`;
    });
  const [fallback] = defaults;
  if (fallback) blocks.push(`\thandle {\n\t\treverse_proxy ${fallback.upstream}\n\t}`);
  const global = '{\n\tadmin off\n\tservers {\n\t\tprotocols h1 h2\n\t}\n}';
  return `${global}\n\n${hosts.join(', ')} {\n${blocks.join('\n\n')}\n}\n`;
}
