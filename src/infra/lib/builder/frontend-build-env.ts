// review:unreviewed

/**
 * Env for the builder's frontend build. APP_MODE selects the baked appConfig (shared/src/config-builder/app-config.ts
 * prefers it over NODE_ENV, which the build script pins to production). APP_ORIGIN is the origin override that same
 * loader reads: the public URLs come from the deploy pipeline. RELEASE_SHA is the release the images report, which the
 * bundle reports too: the build's container has no git. CHUNK_IMPORT_MAP writes the chunk import map inline in index.html,
 * which runs only under the policy the frontend's Caddy sends with the hash the upload stores (`tasks/frontend-assets.ts`).
 */
export function frontendBuildEnv(
  mode: string,
  rows: readonly { service: string; publicUrl?: string }[],
  releaseSha: string,
): Record<'APP_MODE' | 'APP_ORIGIN' | 'RELEASE_SHA' | 'CHUNK_IMPORT_MAP', string> {
  const frontendUrl = rows.find((row) => row.service === 'frontend')?.publicUrl;
  if (!frontendUrl) throw new Error('the frontend public URL is required to build the frontend');
  return { APP_MODE: mode, APP_ORIGIN: frontendUrl, RELEASE_SHA: releaseSha, CHUNK_IMPORT_MAP: 'true' };
}
