// review:unreviewed

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import GithubSlugger from 'github-slugger';
import { toString as textOf } from 'mdast-util-to-string';
import type { ParsePage } from './markdown';

/** Heading anchors of `previous` that `next` no longer has. */
export function removedAnchors(parse: ParsePage, file: string, previous: string, next: string): string[] {
  const anchorsOf = (source: string) => {
    // One slugger per text: a second heading of the same name gets a number
    const slugger = new GithubSlugger();
    return parse(file, source).children.flatMap((node) => (node.type === 'heading' ? [slugger.slug(textOf(node))] : []));
  };
  const left = new Set(anchorsOf(next));
  return anchorsOf(previous).filter((anchor) => !left.has(anchor));
}

/** The Markdown files that link to a heading of `file`, as `path:line`; `route` is the docs page that shows the file. */
export function linksToAnchor(repoRoot: string, file: string, anchor: string, route: string): string[] {
  let matches: string;
  try {
    matches = execFileSync('git', ['-c', 'color.grep=never', 'grep', '--untracked', '-nF', '-e', `#${anchor})`, '--', '*.md', '*.mdx'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
  } catch {
    // git grep exits with an error when nothing matches
    return [];
  }
  return matches.split('\n').flatMap((match) => {
    const [, from, line, text] = /^([^:]+):(\d+):(.*)$/.exec(match) ?? [];
    if (!from) return [];
    const targets = [...text.matchAll(/\]\(([^)#\s]*)#([^)\s]+)\)/g)].filter((link) => link[2] === anchor).map((link) => link[1]);
    const isTarget = (target: string) => target === route || path.posix.join(path.posix.dirname(from), target || path.posix.basename(from)) === file;
    return targets.some(isTarget) ? [`${from}:${line}`] : [];
  });
}
