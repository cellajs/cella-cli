// review status:unreviewed

/** False, after printing `usage`, when `APP_MODE` is unset: run.ts sets it from `--mode`. */
function hasMode(usage: string): boolean {
  if (process.env.APP_MODE) return true;
  console.error(`Usage: ${usage} (or APP_MODE)`);
  return false;
}

/**
 * The hash of this checkout's description of the app for one environment, printed alone on stdout: what an apply records, the engine
 * image's build checks and a builder reports from the target's checkout, keyless.
 * With --json it prints the description itself as the canonical text the hash is taken of, which a builder puts in the manifest beside it.
 * @returns 1 without `--mode` or APP_MODE
 */
export async function main(words: string[]): Promise<number> {
  if (!hasMode('description-hash --mode <staging|production> [--json]')) return 1;
  const [{ appDescription, appDescriptionHash }, { canonicalJson }] = await Promise.all([
    import('../lib/deploy/app-description'),
    import('../lib/deploy/applied-engine'),
  ]);
  process.stdout.write(`${words.includes('--json') ? canonicalJson(await appDescription()) : await appDescriptionHash()}\n`);
  return 0;
}

/**
 * The description of the app for one environment, indented for a reader: the canonical text `description-hash --json` prints on one line.
 * The values `description.app.yml` replaced follow on stderr, which leaves stdout the description alone.
 * @returns 1 without `--mode` or APP_MODE
 */
export async function printDescription(): Promise<number> {
  if (!hasMode('description --mode <staging|production>')) return 1;
  const [{ appDescription }, { canonicalJson }, { replacedValues }, { replacementLines }] = await Promise.all([
    import('../lib/deploy/app-description'),
    import('../lib/deploy/applied-engine'),
    import('../lib/description'),
    import('../lib/description/merge'),
  ]);
  process.stdout.write(`${JSON.stringify(JSON.parse(canonicalJson(await appDescription())), null, 2)}\n`);
  for (const line of replacementLines(replacedValues)) console.error(line);
  return 0;
}
