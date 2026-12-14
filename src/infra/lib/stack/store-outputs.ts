// review status:unreviewed

import { spawnSync } from 'node:child_process';
import { infraDir } from '../utils/paths';

/** The `database` stack output, each value as a string. Empty when the stack has none or cannot be read. */
export function readDatabaseOutputs(env: NodeJS.ProcessEnv, stack: string): Record<string, string> {
  const result = spawnSync('pulumi', ['stack', 'output', 'database', '--json', '--stack', stack], { cwd: infraDir, env, encoding: 'utf8' });
  if (result.status !== 0) return {};
  try {
    const parsed = JSON.parse(result.stdout ?? '{}') as Record<string, unknown> | null;
    return Object.fromEntries(
      Object.entries(parsed ?? {}).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : String(value ?? '')]),
    );
  } catch {
    return {};
  }
}
