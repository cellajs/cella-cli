// review status:unreviewed

import type { z } from 'zod';
import { bucketSchema, managedKeySchema, runtimeSecretSchema, serviceSchema, storeSchema } from './schema';

/** The description's two files from the app root: the template's, and the app's own, which the template never ships. */
export const descriptionFiles = { template: 'cella/infra/description.yml', app: 'cella/infra/description.app.yml' } as const;

/** Keys a JavaScript object reads from its prototype: a parsed file holding one would lose or bend that entry. */
export const prototypeKeys = new Set(['__proto__', 'constructor', 'prototype']);

/** A key path as a message shows it: a key holding anything beyond a name's characters is quoted, a control character escaped. */
export const keyPath = (keys: readonly PropertyKey[]): string =>
  keys.map((key) => (typeof key === 'number' || /^[\w$-]+$/.test(String(key)) ? String(key) : JSON.stringify(String(key)))).join('.');

/** A value of the template's file that the app's file replaced, at its key path. */
export interface ReplacedValue {
  path: string;
  template: unknown;
  app: unknown;
}

/** The merged description, the values the app's file replaced in it and the paths it wrote. */
export interface MergedDescription {
  /** The template's description itself when the app has no file. */
  description: unknown;
  replaced: ReplacedValue[];
  /** The key paths the app's file wrote: each new key, each replaced value, and each list member it added by its index in the merged list. */
  written: string[];
}

/** The registries whose entries the app's file may patch but not declare again, each with the schema an entry parses alone against. */
const entrySchemas = new Map<string, z.ZodType>([
  ['services', serviceSchema],
  ['runtimeSecrets', runtimeSecretSchema],
  ['stores', storeSchema],
  ['managedKeys', managedKeySchema],
  ['buckets', bucketSchema],
]);

const isMap = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isPlain = (value: unknown): boolean => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

function refuse(path: readonly PropertyKey[], message: string): never {
  throw new Error(`${descriptionFiles.app}: ${path.length > 0 ? keyPath(path) : '(root)'}: ${message}`);
}

/** Refuses what the merge has no rule for, anywhere in the app's file: a prototype key, a null and a list member that is no plain value. */
function checkAppFile(value: unknown, path: PropertyKey[]): void {
  if (value === null) refuse(path, `is null: this file adds and replaces values, and a removal edits ${descriptionFiles.template}`);
  if (Array.isArray(value)) {
    value.forEach((member, index) => {
      if (!isPlain(member)) refuse([...path, index], 'takes a string, a number or a boolean: a list merges by its plain values');
    });
  } else if (isMap(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (prototypeKeys.has(key)) refuse([...path, key], 'is a key a JavaScript object reads from its prototype');
      checkAppFile(child, [...path, key]);
    }
  }
}

function mergeValue(template: unknown, app: unknown, path: PropertyKey[], merged: MergedDescription): unknown {
  if (isMap(template) && isMap(app)) {
    const result = { ...template };
    for (const [key, value] of Object.entries(app)) {
      const at = [...path, key];
      if (!Object.hasOwn(template, key)) {
        result[key] = value;
        merged.written.push(keyPath(at));
        continue;
      }
      // An entry that parses alone is a second declaration, which a merge would fold into one entry of two
      if (path.length === 1 && entrySchemas.get(String(path[0]))?.safeParse(value).success) {
        refuse(
          at,
          `is declared whole here and in ${descriptionFiles.template}: keep one declaration, or state here only the fields this file changes`,
        );
      }
      result[key] = mergeValue(template[key], value, at, merged);
    }
    return result;
  }
  if (Array.isArray(template) && Array.isArray(app)) {
    const result = [...template];
    for (const member of app) {
      if (result.includes(member)) continue;
      merged.written.push(keyPath([...path, result.length]));
      result.push(member);
    }
    return result;
  }
  merged.replaced.push({ path: keyPath(path), template, app });
  merged.written.push(keyPath(path));
  return app;
}

/**
 * Merges the app's file into the template's description: two maps key by key, the template's keys first; two lists by appending each
 * member the template's lacks; any other value of the app's replaces the template's and is recorded.
 * @param app the parsed `description.app.yml`: undefined without one, null for a file of comments alone
 * @throws for an app's file that is no map, a prototype key, a null, a list member that is no plain value, or an entry declared in both files
 */
export function mergeDescription(template: unknown, app: unknown): MergedDescription {
  const merged: MergedDescription = { description: template, replaced: [], written: [] };
  if (app === undefined || app === null || !isMap(template)) return merged;
  if (!isMap(app)) refuse([], "takes a map of the description's keys");
  checkAppFile(app, []);
  merged.description = mergeValue(template, app, [], merged);
  return merged;
}

/**
 * Names the app's file in each line of a refusal of the merged description whose key path that file wrote or holds, and both files where
 * the path holds lines of both. Without the app's file the refusal stays as it is.
 * @param error a refusal whose lines read `cella/infra/description.yml: <path>: <message>`
 * @returns the same error, its message rewritten
 */
export function attributed(error: unknown, written: readonly string[]): unknown {
  if (!(error instanceof Error) || written.length === 0) return error;
  const prefix = `${descriptionFiles.template}: `;
  const original = error.message;
  error.message = original
    .split('\n')
    .map((line) => {
      if (!line.startsWith(prefix)) return line;
      const rest = line.slice(prefix.length);
      if (written.some((path) => rest.startsWith(`${path}: `) || rest.startsWith(`${path}.`))) return `${descriptionFiles.app}: ${rest}`;
      const path = rest.split(': ')[0];
      const holdsBoth = path === '(root)' || written.some((writtenPath) => writtenPath.startsWith(`${path}.`));
      return holdsBoth ? `${descriptionFiles.template} and ${descriptionFiles.app}: ${rest}` : line;
    })
    .join('\n');
  if (error.stack) error.stack = error.stack.replace(original, () => error.message);
  return error;
}

/** The replaced values as lines for a person, each with both files' values: none without a replacement. */
export function replacementLines(replaced: readonly ReplacedValue[]): string[] {
  if (replaced.length === 0) return [];
  return [
    `${descriptionFiles.app} replaces ${replaced.length} ${replaced.length === 1 ? 'value' : 'values'} of ${descriptionFiles.template}:`,
    ...replaced.map(({ path, template, app }) => `  ${path}: ${JSON.stringify(template)} replaced by ${JSON.stringify(app)}`),
  ];
}
