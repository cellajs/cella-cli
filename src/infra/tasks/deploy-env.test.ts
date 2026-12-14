// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { buildDeployEnv } from './deploy-env';

const fakeAppConfig = {
  slug: 'cella',
  mode: 'production',
  s3: { region: 'nl-ams', publicBucketName: 'cella-public', privateBucketName: 'cella-private', host: 's3.nl-ams.scw.cloud' },
  domain: 'cella.example',
  frontendUrl: 'https://www.cella.example',
  apiUrl: 'https://www.cella.example/api',
  yjsUrl: 'wss://www.cella.example/yjs',
  mcpUrl: 'https://www.cella.example/mcp',
  oauthUrl: 'https://www.cella.example/oauth',
  services: {
    frontend: { enabled: true, publicUrl: 'https://www.cella.example' },
    backend: { enabled: true, publicUrl: 'https://www.cella.example/api' },
    cdc: { enabled: true },
    yjs: { enabled: false, publicUrl: 'wss://www.cella.example/yjs' },
    mcp: { enabled: false, publicUrl: 'https://www.cella.example/mcp' },
    oauth: { enabled: false, publicUrl: 'https://www.cella.example/oauth' },
  },
  securityEmail: 'security@cella.example',
} as any;

describe('buildDeployEnv', () => {
  it('derives values from appConfig', () => {
    expect(buildDeployEnv(fakeAppConfig)).toEqual({
      stack: 'production',
      region: 'nl-ams',
      frontendBucket: 'cella-frontend',
      publicBucket: 'cella-public',
      diagBucket: 'cella-boot-diag',
      enabledServices: [
        { service: 'backend', publicUrl: 'https://www.cella.example/api', healthUrl: 'https://www.cella.example/api', lbRoute: 'path' },
        { service: 'cdc' },
        { service: 'jobs' },
        { service: 'frontend', publicUrl: 'https://www.cella.example', healthUrl: 'https://www.cella.example', lbRoute: 'default' },
      ],
      buildImages: [
        { service: 'backend', dockerfile: 'Dockerfile', target: 'backend' },
        { service: 'cdc', dockerfile: 'Dockerfile', target: 'cdc' },
        { service: 'frontend', dockerfile: '/engine-assets/caddy/Dockerfile', target: '' },
      ],
      primaryRole: 'backend',
      apexUrl: 'https://cella.example',
    });
  });
});
