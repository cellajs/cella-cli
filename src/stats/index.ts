// review status:unreviewed

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Command } from '../command';
import { runBranchStats } from './branch-count';
import { runStats } from './repository-count';

interface StatsOptions {
  /** The repository to count, relative to the working directory; the working directory itself when unset */
  path?: string;
  /** Count what the current branch changed since it left this ref; the whole repository when unset */
  since?: string;
  md: boolean;
  verbose: boolean;
}

/** Reads git and the upgrade manifest only, so it runs in any repository, one without `cella.config.ts` included. */
export const statsCommand: Command<StatsOptions> = {
  name: 'stats',
  group: 'develop',
  description: 'count files by category and workspace package, or by folder in a repository without packages',
  summary: 'count files by category and package',
  jobs: [],
  operands: ['[path]', 'the repository to count, such as ../cella-cli (default: this one)'],
  options: [
    ['-V, --verbose', 'show detailed output during operations'],
    ['--since <ref>', 'count what the current branch changed since it left <ref>, by kind of file'],
    ['--md', 'with --since: print the table as markdown for a pull request description'],
  ],
  // The header and spinner go to stderr, so stdout holds the table alone
  machineOutput: ['md'],
  parse({ operands, opts }) {
    const [path] = operands;
    const since = typeof opts.since === 'string' && opts.since ? opts.since : undefined;
    const md = opts.md === true;
    if (md && !since) throw new Error('--md goes with --since <ref>');
    return { path, since, md, verbose: opts.verbose === true };
  },
  async run(workingDir, { path, since, md, verbose }) {
    const repoRoot = path ? resolve(workingDir, path) : workingDir;
    if (path && !existsSync(join(repoRoot, '.git'))) throw new Error(`not a git repository: ${repoRoot}`);
    if (since) await runBranchStats(repoRoot, since, { md, verbose });
    else await runStats(repoRoot, verbose);
    return 0;
  },
};
