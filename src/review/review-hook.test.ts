// review:unreviewed

/**
 * The review line is a contract every app's commit hook writes and agents read: these cases pin its form, whose review
 * is stamped, and the README count a commit carries.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitSquash } from '../utils/git';
import { runReviewCheck, runReviewHook } from './review-hook';

let repo: string;
const agentVariable = process.env.CLAUDECODE;

const exec = (cmd: string) => execSync(cmd, { cwd: repo, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
};
const read = (file: string) => fs.readFileSync(path.join(repo, file), 'utf8');
const firstLine = (file: string) => read(file).split('\n')[0];
const commit = () => exec('git -c core.hooksPath=/dev/null add -A && git -c core.hooksPath=/dev/null commit -qm step');
const setStatus = (file: string, status: string) => write(file, read(file).replace(/^\/\/ review.*$/m, `// review:${status}`));
const as = (name: string) => exec(`git config user.name ${name}`);

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'review-hook-'));
  exec('git init -q && git config user.email test@example.test');
  as('alice');
  delete process.env.CLAUDECODE;
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  if (agentVariable === undefined) delete process.env.CLAUDECODE;
  else process.env.CLAUDECODE = agentVariable;
  vi.restoreAllMocks();
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('runReviewHook', () => {
  it('adds an unreviewed line in each comment syntax, after a shebang, front matter or Docker parser directives', async () => {
    write('a.ts', "import x from 'x';\n");
    write('b.css', 'a {}\n');
    write('c.md', '---\ntitle: C\n---\n# C\n');
    write('d.sh', '#!/bin/sh\necho d\n');
    write('e.json', '{}\n');
    write('Dockerfile', '# syntax=docker/dockerfile:1\n# check=skip=InvalidDefaultArgInFrom\nFROM node\n');
    write('app/.env.example', 'A=1\n');
    exec('git add -A');
    expect(await runReviewHook(repo, ['a.ts', 'b.css', 'c.md', 'd.sh', 'e.json', 'Dockerfile', 'app/.env.example'])).toBe(0);

    expect(read('a.ts')).toBe("// review:unreviewed\n\nimport x from 'x';\n");
    expect(firstLine('b.css')).toBe('/* review:unreviewed */');
    expect(read('c.md').split('\n')[3]).toBe('<!-- review:unreviewed -->');
    expect(read('d.sh').split('\n')[1]).toBe('# review:unreviewed');
    expect(read('e.json')).toBe('{}\n');
    expect(read('Dockerfile').split('\n')[2]).toBe('# review:unreviewed');
    expect(firstLine('app/.env.example')).toBe('# review:unreviewed');
  });

  it('stamps a review, adds a reviewer of the same version, and replaces them after a change', async () => {
    write('a.ts', '// review:unreviewed\n\nexport const a = 1;\n');
    commit();

    setStatus('a.ts', 'reviewed');
    expect(await runReviewHook(repo, ['a.ts'])).toBe(0);
    expect(firstLine('a.ts')).toMatch(/^\/\/ review:reviewed by:alice \(\d{4}-\d{2}-\d{2}, [0-9a-f]{8}\)$/);
    commit();

    as('bob');
    setStatus('a.ts', 'reviewed');
    await runReviewHook(repo, ['a.ts']);
    expect(firstLine('a.ts')).toMatch(/^\/\/ review:reviewed by:alice,bob /);
    commit();

    as('carol');
    write('a.ts', `${read('a.ts')}export const b = 2;\n`);
    commit();
    setStatus('a.ts', 'reviewed');
    await runReviewHook(repo, ['a.ts']);
    expect(firstLine('a.ts')).toMatch(/^\/\/ review:reviewed by:carol /);

    setStatus('a.ts', 'unreviewed');
    await runReviewHook(repo, ['a.ts']);
    expect(firstLine('a.ts')).toBe('// review:unreviewed');
  });

  it("stamps the committer on a status a person set when an agent's session runs the commit", async () => {
    write('a.ts', '// review:unreviewed\n\nexport const a = 1;\n');
    commit();

    process.env.CLAUDECODE = '1';
    setStatus('a.ts', 'partly');
    expect(await runReviewHook(repo, ['a.ts'])).toBe(0);
    expect(firstLine('a.ts')).toMatch(/^\/\/ review:partly by:alice \(\d{4}-\d{2}-\d{2}, [0-9a-f]{8}\)$/);
  });

  it('adds lines to new files in pnpm check and stamps no review', async () => {
    write('a.ts', '// review:unreviewed\n\nexport const a = 1;\n');
    commit();
    setStatus('a.ts', 'reviewed');
    write('b.ts', 'export const b = 1;\n');
    expect(await runReviewCheck(repo)).toBe(0);
    expect(firstLine('a.ts')).toBe('// review:reviewed');
    expect(firstLine('b.ts')).toBe('// review:unreviewed');
  });

  it('keeps the review lines a merge brings', async () => {
    write('a.ts', '// review:unreviewed\n\nexport const a = 1;\n');
    commit();
    const main = exec('git branch --show-current');
    exec('git switch -qc side');
    as('dave');
    setStatus('a.ts', 'partly');
    await runReviewHook(repo, ['a.ts']);
    commit();
    const stamped = firstLine('a.ts');

    exec(`git switch -q ${main}`);
    write('b.ts', '// review:unreviewed\n');
    commit();
    exec('git -c core.hooksPath=/dev/null merge -q --no-ff --no-commit side');
    as('erin');
    await runReviewHook(repo, ['a.ts']);
    expect(firstLine('a.ts')).toBe(stamped);
  });

  it('stamps the status a person raised in the commit of an upgrade, and no line upstream wrote', async () => {
    write('a.ts', '// review:unreviewed\n\nexport const a = 1;\n');
    commit();
    write('.git/hooks/pre-commit', '#!/bin/sh\nenv > .git/hook-env\n');
    fs.chmodSync(path.join(repo, '.git/hooks/pre-commit'), 0o755);
    const main = exec('git branch --show-current');
    exec('git switch -qc upstream');
    write('template.ts', '// review:reviewed\n\nexport const t = 1;\n');
    write('raised.ts', '// review:unreviewed\n\nexport const r = 1;\n');
    commit();
    exec(`git switch -q ${main}`);
    exec('git -c core.hooksPath=/dev/null merge -q --no-ff --no-commit upstream');
    // A status a person raises while the merge is staged is no line of upstream's
    setStatus('raised.ts', 'reviewed');
    exec('git add -A');
    await commitSquash(repo, 'chore: upgrade');

    const [name = '', value = ''] =
      read('.git/hook-env')
        .match(/^CELLA_UPGRADE_COMMIT=.*$/m)?.[0]
        .split('=') ?? [];
    exec('git reset -q --soft HEAD^');
    vi.stubEnv(name, value);
    await runReviewHook(repo, ['template.ts', 'raised.ts']);
    vi.unstubAllEnvs();
    expect(firstLine('template.ts')).toBe('// review:reviewed');
    expect(firstLine('raised.ts')).toMatch(/^\/\/ review:reviewed by:/);
  });

  it('keeps a stamp that arrives without a merge in progress, and stamps a status raised on a stamped line', async () => {
    write('a.ts', '// review:unreviewed\n\nexport const a = 1;\n');
    commit();
    const main = exec('git branch --show-current');
    exec('git switch -qc side');
    const stamped = '// review:partly by:dave (2026-01-02, abcd1234)';
    write('a.ts', `${stamped}\n\nexport const a = 1;\n`);
    commit();

    // An upgrade commits its merge as one parent, as a squash merge does: git names no merge to the hook.
    exec(`git switch -q ${main}`);
    exec('git merge -q --squash side');
    as('erin');
    await runReviewHook(repo, ['a.ts']);
    expect(firstLine('a.ts')).toBe(stamped);
    commit();

    exec('git mv a.ts b.ts');
    await runReviewHook(repo, ['b.ts']);
    expect(firstLine('b.ts')).toBe(stamped);
    commit();

    write('b.ts', read('b.ts').replace('review:partly', 'review:reviewed'));
    await runReviewHook(repo, ['b.ts']);
    expect(firstLine('b.ts')).toMatch(/^\/\/ review:reviewed by:erin /);
  });

  it('rewrites a line of CLI 0.16, keeping its reviewer, date and fingerprint', async () => {
    write('a.ts', '// review:dave status:partly (2026-01-02, abcd1234)\n\nexport const a = 1;\n');
    write('b.ts', '// review status:unreviewed\n\nexport const b = 1;\n');
    write('c.ts', '// review status:unreviewed\n\nexport const c = 1;\n');
    commit();

    // An app's upgrade runs `pnpm check` and then commits: the hook finds today's form over a last commit in the old one.
    expect(await runReviewCheck(repo)).toBe(0);
    as('erin');
    write('c.ts', '// review status:reviewed\n\nexport const c = 1;\n');
    expect(await runReviewHook(repo, ['a.ts', 'b.ts', 'c.ts'])).toBe(0);
    expect(firstLine('a.ts')).toBe('// review:partly by:dave (2026-01-02, abcd1234)');
    expect(firstLine('b.ts')).toBe('// review:unreviewed');
    expect(firstLine('c.ts')).toMatch(/^\/\/ review:reviewed by:erin /);
  });

  it('writes the README count into the commit and leaves other unstaged README edits out', async () => {
    write('README.md', '<!-- review:unreviewed -->\n# App\n\n<!-- review-count -->\n<!-- /review-count -->\n');
    write('a.ts', '// review:unreviewed\n\nexport const a = 1;\n');
    commit();

    write('README.md', `${read('README.md')}A line not yet staged.\n`);
    setStatus('a.ts', 'reviewed');
    exec('git add a.ts');
    expect(await runReviewHook(repo, ['a.ts'])).toBe(0);

    const staged = exec('git show :README.md');
    expect(staged).toContain('<summary>Reviewed so far: 1 file fully and 0 partly out of about 2 (50%), 0 changed since review</summary>');
    expect(staged).toContain('| (root) | 2 | 1 | 0 | 50% | 0 |');
    expect(staged).not.toContain('A line not yet staged.');
    expect(read('README.md')).toContain('A line not yet staged.');
    expect(read('README.md')).toContain('(50%), 0 changed since review</summary>');
  });

  it('counts a reviewed file whose text changed since as changed, until its status is typed again', async () => {
    write('README.md', '<!-- review:unreviewed -->\n# App\n\n<!-- review-count -->\n<!-- /review-count -->\n');
    write('a.ts', '// review:unreviewed\n\nexport const a = 1;\n');
    commit();
    setStatus('a.ts', 'reviewed');
    await runReviewHook(repo, ['a.ts']);
    commit();

    write('a.ts', read('a.ts').replace('a = 1', 'a = 2'));
    await runReviewHook(repo, ['a.ts']);
    expect(read('README.md')).toContain('| (root) | 2 | 0 | 0 | 0% | 1 |');
    commit();

    setStatus('a.ts', 'reviewed');
    await runReviewHook(repo, ['a.ts']);
    expect(read('README.md')).toContain('| (root) | 2 | 1 | 0 | 50% | 0 |');
  });
});
