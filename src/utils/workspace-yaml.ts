// review status:unreviewed

import { parseDocument } from 'yaml';

/** A parsed YAML value as a map; empty for a scalar, a list or nothing. */
export const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** A top-level setting of the file as plain data, e.g. the `catalog` map; undefined when it is missing. */
export function readTopLevel(content: string, key: string): unknown {
  return asRecord(parseDocument(content).toJS())[key];
}
