// review status:unreviewed

/**
 * Tests for the shared diff helpers.
 *
 * Covers `gitDiffFile`, `renderDiffPage` (static, self-contained HTML from
 * patches in sections), `writeDiffPage` (a page in the git dir) and
 * `openInBrowser` (platform opener). We shim `open`/`xdg-open` on PATH so the
 * opener's arguments are recorded instead of launching a real browser.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exec, gitUser } from '../../tests/helpers/test-env';
import { gitDiffFile, openInBrowser, renderDiffPage, writeDiffPage } from './diff-page';

describe('diff helpers', () => {
  let testDir: string;
  let repoRoot: string;
  let binDir: string;
  let argsFile: string;
  let originalPath: string | undefined;

  /** Working-tree patch (HEAD vs modified x.ts) with standard a/ b/ prefixes. */
  function makePatch(): Promise<string> {
    fs.writeFileSync(path.join(repoRoot, 'x.ts'), 'const side = "app content";\n');
    return gitDiffFile(repoRoot, 'HEAD', 'x.ts');
  }

  /** Page text without tags: highlighting splits lines into token spans. */
  function visibleText(html: string): string {
    // Tags are stripped repeatedly until a fixed point so nested/partial
    // brackets can't survive a single pass (CodeQL js/incomplete-multi-character-sanitization).
    let text = html;
    let previous: string;
    do {
      previous = text;
      text = text.replace(/<[^>]*>/g, '');
    } while (text !== previous);
    return text;
  }

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cella-diff-test-'));
    repoRoot = path.join(testDir, 'app');
    binDir = path.join(testDir, 'bin');
    argsFile = path.join(testDir, 'open-args.txt');
    fs.mkdirSync(binDir);

    // Fake `open` (darwin) and `xdg-open` (linux) that record their args.
    for (const opener of ['open', 'xdg-open']) {
      const shim = path.join(binDir, opener);
      fs.writeFileSync(shim, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$OPEN_ARGS_FILE"\n`);
      fs.chmodSync(shim, 0o755);
    }

    // Real git repo with a committed file used as the upstream side.
    fs.mkdirSync(repoRoot);
    exec('git init -b main', repoRoot);
    exec(gitUser, repoRoot);
    fs.writeFileSync(path.join(repoRoot, 'x.ts'), 'const side = "upstream content";\n');
    exec('git add -A && git commit -m "initial"', repoRoot);

    originalPath = process.env.PATH;
    vi.stubEnv('PATH', `${binDir}:${originalPath ?? ''}`);
    vi.stubEnv('OPEN_ARGS_FILE', argsFile);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  describe('gitDiffFile', () => {
    it('keeps standard a/ b/ prefixes (renderer input)', async () => {
      const patch = await makePatch();

      expect(patch).toContain('--- a/x.ts');
      expect(patch).toContain('+++ b/x.ts');
    });

    // raak's upgrades printed `parsePatchContent: hunk line count mismatch` for hunks ending in a blank line
    it('keeps a last context line that is blank, so the renderer parses the hunk as git counts it', async () => {
      fs.writeFileSync(path.join(repoRoot, 'x.ts'), 'const side = "upstream content";\n\n');
      exec('git commit -qam "blank line"', repoRoot);
      fs.writeFileSync(path.join(repoRoot, 'x.ts'), 'const side = "app content";\n\n');
      const patch = await gitDiffFile(repoRoot, 'HEAD', 'x.ts');

      const { parsePatchFiles } = await import('@pierre/diffs');
      expect(() => parsePatchFiles(patch, { throwOnError: true })).not.toThrow();
    });

    it('returns empty output for an unchanged file', async () => {
      expect(await gitDiffFile(repoRoot, 'HEAD', 'x.ts')).toBe('');
    });

    it('throws a clear error for an invalid ref', async () => {
      await expect(gitDiffFile(repoRoot, 'no-such-ref', 'x.ts')).rejects.toThrow();
    });
  });

  describe('renderDiffPage', () => {
    it('renders a complete, self-contained page with both sides of the change', async () => {
      const html = await renderDiffPage([{ files: [{ path: 'x.ts', patch: await makePatch() }] }], {
        title: 'x.ts',
        note: 'cella ← → myfork',
      });

      expect(html).toContain('<!doctype html>');
      const text = visibleText(html);
      expect(text).toContain('upstream content');
      expect(text).toContain('app content');
      // Self-contained: styles inline, no external requests.
      expect(html).toContain('<style');
      expect(html).not.toContain('src="http');
      // The fragment must live in declarative shadow DOM: the library's palette
      // (red/green line backgrounds) is defined on :host, which matches nothing
      // outside a shadow root.
      expect(html).toContain('shadowrootmode="open"');
      expect(text).toContain('cella ← → myfork');
      // One untitled section: no section index.
      expect(html).not.toContain('<nav>');
    });

    it('renders titled sections with counts, an index, and the files left off the page', async () => {
      const patch = await makePatch();
      const html = await renderDiffPage(
        [
          { title: 'first', hint: 'what these show', files: [{ path: 'x.ts', patch }] },
          { title: 'second', files: [{ path: 'x.ts', patch }], omitted: ['y.bin'] },
        ],
        { title: 'analyze review' },
      );

      expect(html.match(/shadowrootmode="open"/g)).toHaveLength(2);
      expect(html).toContain('<a href="#section-1">first</a>');
      expect(html).toContain('<a href="#section-2">second</a>');
      const text = visibleText(html);
      expect(text).toContain('first · 1 file');
      expect(text).toContain('second · 2 files');
      expect(text).toContain('what these show');
      expect(text).toContain('Not shown here');
      expect(text).toContain('y.bin');
    });

    it('escapes HTML in the title, note, section text and omitted lines', async () => {
      const html = await renderDiffPage(
        [{ title: '<b>t</b>', hint: 'a & b', files: [{ path: 'x.ts', patch: await makePatch() }], omitted: ['"q"'] }],
        { title: '<script>alert(1)</script>', note: 'app "quoted"' },
      );

      expect(html).not.toContain('<script>alert(1)</script>');
      expect(html).toContain('&lt;script&gt;');
      expect(html).toContain('&lt;b&gt;t&lt;/b&gt;');
      expect(html).toContain('a &amp; b');
      expect(html).toContain('&quot;q&quot;');
    });
  });

  describe('writeDiffPage', () => {
    it("writes the page into the repo's git dir under a stable, flat name", async () => {
      const pagePath = await writeDiffPage([{ files: [{ path: 'x.ts', patch: await makePatch() }] }], { title: 'x.ts' }, repoRoot, 'src/utils/x.ts');

      expect(fs.realpathSync(pagePath)).toBe(path.join(fs.realpathSync(repoRoot), '.git', 'cella-diff', 'src-utils-x.ts.html'));
      expect(fs.readFileSync(pagePath, 'utf-8')).toContain('<!doctype html>');
      // Inside the git dir: the page never shows up as an untracked file.
      expect(exec('git status --porcelain', repoRoot)).toBe('M x.ts');
    });
  });

  describe('openInBrowser', () => {
    it('passes the target to the platform opener and reports success', () => {
      expect(openInBrowser('/tmp/page.html')).toBe(true);
      expect(fs.readFileSync(argsFile, 'utf-8')).toContain('/tmp/page.html');
    });

    it('returns false when the opener fails', () => {
      for (const opener of ['open', 'xdg-open']) fs.writeFileSync(path.join(binDir, opener), '#!/bin/sh\nexit 1\n');

      expect(openInBrowser('/tmp/page.html')).toBe(false);
    });
  });
});
