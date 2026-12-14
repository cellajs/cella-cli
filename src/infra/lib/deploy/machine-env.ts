// review status:unreviewed

import type { EngineConfig } from '../description/schema';
import { type RuntimeEnvEntry, runtimeEnvEntries } from '../runtime-secrets';
import { carriedServices, deployedServices } from '../services';
import { isEnvFileDeliverable } from '../utils/compose-env-value';

/** The names each machine of an environment carries in its env file: its own service's, and on the singleVM host those of every service it carries. */
export function machineEnvEntries(appConfig: Pick<EngineConfig, 'services' | 'singleVM'>): Array<{ service: string; entries: RuntimeEnvEntry[] }> {
  return deployedServices(appConfig.services, appConfig.singleVM).map((machine) => ({
    service: machine.slug,
    entries: runtimeEnvEntries(carriedServices(appConfig.services, appConfig.singleVM, machine)),
  }));
}

/**
 * The required names no container of the runtime folder holds a version of, from the folder's listing alone: the deploy's check before the
 * build, which reads no value. A version whose value is empty, spans lines or holds `'` still ends the run blocked at the composition.
 */
export function requiredWithoutValue(
  machines: ReadonlyArray<{ entries: readonly RuntimeEnvEntry[] }>,
  listed: ReadonlyArray<{ name: string; version_count?: number }>,
): RuntimeEnvEntry[] {
  const stored = new Set(listed.filter((secret) => (secret.version_count ?? 0) > 0).map((secret) => secret.name));
  const missing = new Map<string, RuntimeEnvEntry>();
  for (const { entries } of machines) {
    for (const entry of entries) if (entry.required && !stored.has(entry.secretName)) missing.set(`${entry.envVar} [${entry.secretName}]`, entry);
  }
  return [...missing.values()];
}

/**
 * Compose each machine's env file from the runtime values, one `NAME='value'` line per name it carries, which Compose reads literally. A
 * required name without a value, or a value that is not one line or holds `'`, is owed: the operator stores it. A caller decides what an
 * owed value ends.
 * @returns each machine's file, and one sentence per kind of value owed, naming every one; `owed` is empty when nothing is
 */
export function composeMachineEnvs(
  machines: ReadonlyArray<{ service: string; entries: readonly RuntimeEnvEntry[] }>,
  values: ReadonlyMap<string, string>,
): { files: Record<string, string>; owed: string[] } {
  const missing = new Set<string>();
  const multiline = new Set<string>();
  const quoted = new Set<string>();
  const files: Record<string, string> = {};
  for (const { service, entries } of machines) {
    const lines: string[] = [];
    for (const entry of entries) {
      const value = values.get(entry.secretName);
      if (value === undefined || value === '') {
        if (entry.required) missing.add(`${entry.envVar} [${entry.secretName}]`);
        continue;
      }
      const verdict = isEnvFileDeliverable(value);
      if (verdict.ok) lines.push(`${entry.envVar}='${value}'`);
      else (verdict.reason === 'quote' ? quoted : multiline).add(`${entry.envVar} [${entry.secretName}]`);
    }
    files[service] = lines.length > 0 ? `${lines.join('\n')}\n` : '';
  }
  const owed = [
    ...(missing.size > 0 ? [`required runtime values are not set: ${[...missing].join(', ')}`] : []),
    ...(multiline.size > 0 ? [`values are not one line: ${[...multiline].join(', ')}`] : []),
    ...(quoted.size > 0 ? [`values hold a single quote or end in a backslash, which the env file cannot carry: ${[...quoted].join(', ')}`] : []),
  ];
  return { files, owed };
}
