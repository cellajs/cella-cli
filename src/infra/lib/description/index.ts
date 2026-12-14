// review status:unreviewed

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { errorMessage } from '../utils/errors';
import { infraDir, repoRoot } from '../utils/paths';
import { attributed, descriptionFiles, mergeDescription, type ReplacedValue } from './merge';
import { type FileRegistries, resolveFile } from './resolve';

/** Imports a file of the app root by path and reads one export: the app stage and a derived secret's first `derive` call it. */
export async function importAppExport(path: string, exportName: string): Promise<unknown> {
  const module: Record<string, unknown> = await import(pathToFileURL(join(repoRoot, path)).href);
  return module[exportName];
}

const fileNames = new Set(Object.values(descriptionFiles).map((file) => basename(file)));
for (const name of readdirSync(infraDir)) {
  // A misspelled description.app.yml would be left out unread, and its services with it
  if (/^description.*\.y.*ml$/i.test(name) && !fileNames.has(name)) {
    throw new Error(
      `cella/infra/${name}: the engine reads ${descriptionFiles.template} and ${descriptionFiles.app} alone: rename or remove this file`,
    );
  }
}

/** Parses one of the two files, undefined when it is absent. A YAML error names the file. */
function readDescriptionFile(file: string): unknown {
  const path = join(infraDir, basename(file));
  if (!existsSync(path)) return undefined;
  try {
    return parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${file}: ${errorMessage(error)}`);
  }
}

const { description, replaced, written } = mergeDescription(
  readDescriptionFile(descriptionFiles.template),
  readDescriptionFile(descriptionFiles.app),
);

/** The template's values that `description.app.yml` replaced, which `description` lists and a plan counts. They stay out of the hash. */
export const replacedValues: readonly ReplacedValue[] = replaced;

/** The key paths `description.app.yml` wrote: a refusal of one of them names that file. */
export const appWrittenPaths: readonly string[] = written;

function resolveDescription(): FileRegistries {
  try {
    return resolveFile(description, importAppExport);
  } catch (error) {
    throw attributed(error, written);
  }
}

/**
 * The file stage: the registries of `cella/infra/description.yml` with the app's `description.app.yml` merged in, which import nothing of
 * the app: any module may load them before the entry point sets `APP_MODE`. The engine config and the proxy's header values are the app
 * stage's (`./app`).
 */
export const {
  appServices,
  processIdentityEnv,
  generalConfig,
  runtimeSecretsConfig,
  managedKeysConfig,
  databaseConfig,
  appBuckets,
  proxyHeadersReference,
} = resolveDescription();
