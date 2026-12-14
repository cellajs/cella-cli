// review status:unreviewed

import { spawnSync } from 'node:child_process';
import { infraDir } from '../utils/paths';

/**
 * The `database` stack output, each value as a string, which the program always exports.
 * @throws when `pulumi stack output` fails or prints what does not parse: an empty answer would read as a stack without a database
 */
export function readDatabaseOutputs(env: NodeJS.ProcessEnv, stack: string): Record<string, string> {
  const result = spawnSync('pulumi', ['stack', 'output', 'database', '--json', '--stack', stack], { cwd: infraDir, env, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`pulumi stack output database exited ${result.status ?? result.error?.message}: ${(result.stderr ?? '').trim()}`);
  }
  try {
    const parsed = JSON.parse(result.stdout ?? '{}') as Record<string, unknown> | null;
    return Object.fromEntries(
      Object.entries(parsed ?? {}).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : String(value ?? '')]),
    );
  } catch {
    throw new Error('pulumi stack output database printed what does not parse as JSON');
  }
}
