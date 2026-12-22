// review:unreviewed

import { fetchDefaultHead, fileAt } from './git-remote';
import { environmentsFile } from './target';

/**
 * The environments file at the head of the repository's default branch, or '' when that commit has none. The head is fetched into `dir`, an
 * empty folder, without file contents, and then only this one file's content.
 * @throws when the repository names no default branch or a git command fails.
 */
export async function readEnvironmentsFile(opts: { repository: string; key: string | undefined; dir: string }): Promise<string> {
  const head = await fetchDefaultHead(opts, ['--depth', '1', '--filter=blob:none']);
  return fileAt(opts, head, environmentsFile);
}
