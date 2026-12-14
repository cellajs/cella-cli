// review status:unreviewed

import type { BuildImageRow } from '../lib/builder/build-images';
import type { EngineConfig } from '../lib/description/schema';
import { machineRoles } from '../lib/machine-roles';
import { deriveInfra, redirectedApexOrigin } from '../lib/naming';
import { appStorageNeeds, enabledServices, serviceEndpoints } from '../lib/services';

/** One enabled service as the deploy's build, frontend build and smoke tests read it. */
export interface EnabledServiceRow {
  service: string;
  publicUrl?: string;
  /** Set for a service the load balancer routes to; an internal-only service has none. */
  healthUrl?: string;
  lbRoute?: string;
}

/** The deploy env table: the buckets, the enabled services and the images to build. */
export interface DeployEnv {
  stack: string;
  region: string;
  /** Absent when the registry implies no SPA bucket (a frontend-less app): the deploy then uploads and publishes no frontend file. */
  frontendBucket?: string;
  publicBucket?: string;
  diagBucket: string;
  enabledServices: EnabledServiceRow[];
  buildImages: BuildImageRow[];
  primaryRole?: string;
  /** The zone apex the load balancer redirects to the app host, for smoke's apex check; absent when that host is no `www.<zone>`. */
  apexUrl?: string;
}

/** Pure builder that produces the deploy env table from an appConfig. */
export function buildDeployEnv(appConfig: EngineConfig): DeployEnv {
  const { naming, dnsZone } = deriveInfra(appConfig);
  const enabled = enabledServices(appConfig.services);
  const serviceUrls = appConfig.services as Record<string, { publicUrl?: string }>;
  const serviceUrl = (slug: string): string | undefined => serviceUrls[slug]?.publicUrl;
  const urls = new Map(serviceEndpoints(appConfig).map((endpoint) => [endpoint.slug, endpoint.url]));
  const enabledServiceRows = enabled.map(
    (service): EnabledServiceRow => ({
      service: service.slug,
      publicUrl: serviceUrl(service.slug),
      healthUrl: service.lbRoute ? urls.get(service.slug) : undefined,
      lbRoute: service.lbRoute,
    }),
  );
  const defaultRoute = enabled.find((service) => service.lbRoute === 'default');
  const defaultRouteUrl = defaultRoute ? serviceUrl(defaultRoute.slug) : undefined;
  const buildImages = enabled
    .filter((service) => !service.reusesImageOf)
    .map((service): BuildImageRow => {
      if (!service.dockerfile) throw new Error(`Service '${service.slug}' builds its own image but has no dockerfile in cella/infra/description.yml`);
      return { service: service.slug, dockerfile: service.dockerfile, target: service.target ?? '' };
    });

  return {
    stack: appConfig.mode,
    region: appConfig.s3.region,
    frontendBucket: appStorageNeeds(enabled).spaBucket ? naming.frontendBucket : undefined,
    publicBucket: appStorageNeeds(enabled).uploadBuckets ? naming.publicBucket : undefined,
    diagBucket: naming.bootDiagBucket,
    enabledServices: enabledServiceRows,
    buildImages,
    primaryRole: machineRoles(appConfig).find((role) => role.primary)?.role,
    apexUrl: defaultRouteUrl ? redirectedApexOrigin(new URL(defaultRouteUrl).hostname, dnsZone) : undefined,
  };
}
