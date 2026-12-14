// review status:unreviewed

import { join } from 'node:path';
import { appBuckets, appServices, appWrittenPaths, importAppExport, proxyHeadersReference, runtimeSecretsConfig } from './index';
import { attributed } from './merge';
import { resolveApp } from './resolve';

/**
 * The app stage: the app's `appConfig` for the `APP_MODE` the entry point set, checked against the file stage, each routed service's path
 * and the values its references name. Only the Pulumi program's context imports it statically; every other module imports it once `APP_MODE` is set.
 */
export const { engineConfig, pathPrefixes, proxyHeaders, derivationProbes } = await resolveApp(
  { appServices, runtimeSecretsConfig, proxyHeadersReference, appBuckets },
  await importAppExport(join('shared', 'index.ts'), 'appConfig'),
  process.env.APP_MODE,
  importAppExport,
).catch((error: unknown) => {
  throw attributed(error, appWrittenPaths);
});
