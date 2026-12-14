// review status:unreviewed

import { isEnvironment } from '../lib/stack/environment';
import { getFlag } from '../lib/utils/args';

const verbs: readonly string[] = ['deploy', 'tick', 'compose', 'caddyfile'];
const usage = 'Usage: host <deploy|tick|compose|caddyfile> --mode <production|staging> [--retry <n>]';

/**
 * The task `host`: deploys, ticks or prints the one-host placement of the mode's environment. Each verb's module loads the app's config
 * as it is imported, for the mode run.ts set `APP_MODE` to.
 * @returns 1 after one usage line for a missing or unknown verb, mode or retry counter; a deploy's ExitCodeError reaches `runTask`, which
 * ends with its code
 */
export async function main(words: string[]): Promise<number> {
  const [verb] = words;
  const mode = getFlag(words, '--mode');
  const retry = Number(getFlag(words, '--retry') ?? 0);
  if (!verb || !verbs.includes(verb) || !mode || !isEnvironment(mode) || !Number.isInteger(retry) || retry < 0) {
    console.error(usage);
    return 1;
  }

  if (verb === 'tick') return (await import('./tick')).hostTick({ mode });
  const host = await import('./deploy');
  if (verb === 'compose') process.stdout.write(host.renderedCompose());
  else if (verb === 'caddyfile') process.stdout.write(host.renderedCaddyfile());
  else await host.hostDeploy({ mode, retry });
  return 0;
}
