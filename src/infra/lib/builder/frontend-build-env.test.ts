// review:unreviewed

import { describe, expect, it } from 'vitest';
import { frontendBuildEnv } from './frontend-build-env';

describe('frontendBuildEnv', () => {
  it('emits APP_MODE, the config-loader origin override from enabled services JSON, the release and the chunk import map', () => {
    const rows = [
      { service: 'backend', publicUrl: 'https://app.example/api' },
      { service: 'frontend', publicUrl: 'https://app.example' },
      { service: 'cdc' },
    ];
    expect(frontendBuildEnv('staging', rows, 'abc123')).toEqual({
      APP_MODE: 'staging',
      APP_ORIGIN: 'https://app.example',
      RELEASE_SHA: 'abc123',
      CHUNK_IMPORT_MAP: 'true',
    });
  });

  it('throws when the frontend public URL is absent', () => {
    expect(() => frontendBuildEnv('production', [{ service: 'backend', publicUrl: 'https://app.example/api' }], 'abc123')).toThrow(/frontend/);
  });
});
