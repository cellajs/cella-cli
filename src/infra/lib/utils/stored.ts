// review status:unreviewed

import type { z } from 'zod';
import { errorMessage } from './errors';

/**
 * Parse a record the engine stored, in a bucket or a file, against its schema: another engine version or a hand may have written it.
 * @param remedy what the operator does about a record that does not parse, said after every refusal
 * @throws `<what>: not valid JSON (<the parser's message>)`, or `<what>: <path>: <issue>` for each issue, followed by `; <remedy>`
 */
export function parseStored<T extends z.ZodType>(schema: T, text: string, what: string, remedy?: string): z.output<T> {
  const tail = remedy ? `; ${remedy}` : '';
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${what}: not valid JSON (${errorMessage(err)})${tail}`);
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map(({ path, message }) => (path.length > 0 ? `${path.join('.')}: ${message}` : message));
  throw new Error(`${what}: ${issues.join('; ')}${tail}`);
}
