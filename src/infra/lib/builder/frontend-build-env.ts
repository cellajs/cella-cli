// review:unreviewed

/**
 * Env for the builder's frontend build. APP_MODE selects the baked appConfig, origin included (shared/src/config-builder/app-config.ts
 * prefers it over NODE_ENV, which the build script pins to production). RELEASE_SHA is the release the images report, which the
 * bundle reports too: the build's container has no git. CHUNK_IMPORT_MAP writes the chunk import map inline in index.html,
 * which runs only under the policy the frontend's Caddy sends with the hash the upload stores (`tasks/frontend-assets.ts`).
 */
export function frontendBuildEnv(mode: string, releaseSha: string): Record<'APP_MODE' | 'RELEASE_SHA' | 'CHUNK_IMPORT_MAP', string> {
  return { APP_MODE: mode, RELEASE_SHA: releaseSha, CHUNK_IMPORT_MAP: 'true' };
}
