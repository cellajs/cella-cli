// review status:unreviewed

import type { Environment } from './stack/environment';

/** A value fixed for all deploy modes, or varying per mode (e.g. a larger DB in prod only). */
export type PerMode<T> = T | Partial<Record<Environment, T>>;

/** Resolve a `PerMode` value for the active deploy mode (throws if a map omits it). */
export function resolvePerMode<T extends string | number>(value: PerMode<T>, mode: Environment): T {
  if (typeof value !== 'object') return value;
  const resolved = value[mode];
  if (resolved === undefined) throw new Error(`general: no value for mode '${mode}' in per-mode map ${JSON.stringify(value)}.`);
  return resolved;
}
