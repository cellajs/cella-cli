// review status:unreviewed

import type { EngineConfig } from '../../lib/description/schema';

/** Minimal cella-shaped EngineConfig fixture for pure derivation tests. */
export function fakeConfig(overrides: Partial<EngineConfig> = {}): EngineConfig {
  return {
    slug: 'cella',
    appSlug: 'cella',
    mode: 'production',
    domain: 'cellajs.com',
    frontendUrl: 'https://www.cellajs.com',
    apiUrl: 'https://www.cellajs.com/api',
    singleVM: false,
    services: {
      frontend: { enabled: true, publicUrl: 'https://www.cellajs.com' },
      backend: { enabled: true, publicUrl: 'https://www.cellajs.com/api' },
      cdc: { enabled: true },
      yjs: { enabled: false, publicUrl: 'wss://www.cellajs.com/yjs' },
      mcp: { enabled: false, publicUrl: 'https://www.cellajs.com/mcp' },
      oauth: { enabled: false, publicUrl: 'https://www.cellajs.com/oauth' },
    },
    s3: {
      host: 's3.nl-ams.scw.cloud',
      region: 'nl-ams',
      publicBucketName: 'cella-public',
      privateBucketName: 'cella-private',
      publicCDNUrl: 'https://cella-public.s3.nl-ams.scw.cloud',
      privateCDNUrl: 'https://cella-private.s3.nl-ams.scw.cloud',
    },
    retention: { backupDays: 7 },
    ...overrides,
  };
}

/** The app stage's path prefixes of `fakeConfig`: the path of each routed service's URL. */
export const fakePathPrefixes: ReadonlyMap<string, string> = new Map([
  ['backend', '/api'],
  ['yjs', '/yjs'],
  ['mcp', '/mcp'],
  ['oauth', '/oauth'],
]);

/** A minimal valid service registry entry to hang port variations on. */
export const fakeService = {
  image: 'r/x:latest',
  port: 4000,
  startPeriod: '10s',
  replacementStrategy: 'start-first',
  instanceType: 'DEV1-S',
} as const;
