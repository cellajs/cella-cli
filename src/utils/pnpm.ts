// review status:unreviewed

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Runs a pnpm command to completion with its output captured; `ok` is false on a non-zero exit. */
export async function runPnpm(args: string[], cwd: string): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('pnpm', args, {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
      cwd,
    });
    return { ok: true, stdout, stderr };
  } catch (error) {
    // When pnpm wrote nothing (it did not start), the error itself explains the failure.
    const { stdout = '', stderr = '' } = error as { stdout?: string; stderr?: string };
    return { ok: false, stdout, stderr: stdout || stderr ? stderr : String(error) };
  }
}

/** pnpm's `minimumReleaseAge` in minutes; 0 when it is unset or unreadable. */
export async function readReleaseAgeMinutes(cwd: string): Promise<number> {
  const minutes = Number.parseInt((await runPnpm(['config', 'get', 'minimumReleaseAge'], cwd)).stdout, 10);
  return Number.isNaN(minutes) ? 0 : minutes;
}
