// review status:unreviewed

import { rootPackage } from '../../utils/app';
import { frontendScript } from '../lib/builder/builder-machine';
import { repoRoot } from '../lib/utils/paths';

/**
 * Print the builder's frontend script as a deploy would hand it to the builder machine, for a run outside a deploy: CI's frontend-build job
 * runs it on every PR, so a change the builder cannot build fails there and not at the release deploy.
 * Usage: `pnpm cella infra builder-script frontend`.
 */
export async function main(words: string[]): Promise<number> {
  if (words[0] !== 'frontend') {
    console.error('Usage: builder-script frontend');
    return 1;
  }
  const pnpmVersion = rootPackage(repoRoot).packageManager?.match(/^pnpm@(.+)$/)?.[1];
  if (!pnpmVersion) throw new Error("the builder installs the pnpm the root package.json's 'packageManager' names");
  process.stdout.write(frontendScript(pnpmVersion));
  return 0;
}
