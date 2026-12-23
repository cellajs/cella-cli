// review:unreviewed

import { writeFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PromptBack } from '../prompts/back';
import { whatNow } from '../prompts/what-now';
import { forgetSession, startMenuSession } from '../session';
import { endAction, type InfraContext } from '../shared';
import { actionRunners, runAction } from './index';

vi.mock('node:fs', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:fs')>()), writeFileSync: vi.fn() }));
vi.mock('../../lib/utils/paths', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/utils/paths')>()),
  debugFile: (stem: string, extension: string) => `/app/cella/infra/.debug/${stem}.${extension}`,
}));
vi.mock('../prompts/what-now', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../prompts/what-now')>()),
  whatNow: vi.fn(),
}));

const context = {} as InfraContext;

/** The lines the run printed, without their colors. */
let lines: string[];

beforeEach(() => {
  lines = [];
  vi.spyOn(console, 'error').mockImplementation((line: string) => lines.push(stripVTControlCharacters(line)));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.mocked(whatNow).mockReset();
  forgetSession();
});

/** An aborted prompt, as Inquirer rejects it on Ctrl-C. */
function promptAbort(): Error {
  const error = new Error('User force closed the prompt with SIGINT');
  error.name = 'ExitPromptError';
  return error;
}

describe('runAction', () => {
  it('resolves to 0 when the action runs to its end', async () => {
    const runner = vi.spyOn(actionRunners, 'status').mockResolvedValue(undefined);
    await expect(runAction('status', context)).resolves.toEqual({ code: 0 });
    expect(runner).toHaveBeenCalledWith(context);
  });

  it('resolves to the code an action ended itself with, and prints nothing more', async () => {
    vi.spyOn(actionRunners, 'apply').mockImplementationOnce(async () => endAction(2));
    await expect(runAction('apply', context)).resolves.toEqual({ code: 2 });
    vi.spyOn(actionRunners, 'apply').mockImplementationOnce(async () => endAction(0));
    await expect(runAction('apply', context)).resolves.toEqual({ code: 0 });
    expect(lines).toEqual([]);
  });

  it('reports a failure the action did not expect in one line, names the file that keeps its stack, and resolves to 1', async () => {
    vi.spyOn(actionRunners, 'unlock').mockRejectedValue(new Error('AccessDenied: the state bucket rejected this key'));
    await expect(runAction('unlock', context)).resolves.toEqual({ code: 1 });
    expect(lines[0]).toContain('"unlock" failed: AccessDenied: the state bucket rejected this key');
    expect(lines[1]).toContain('/app/cella/infra/.debug/unlock.stack.txt');
    expect(lines).toHaveLength(2);
    expect(writeFileSync).toHaveBeenCalledWith('/app/cella/infra/.debug/unlock.stack.txt', expect.stringContaining('AccessDenied'));
  });

  it('lets a Ctrl-C at a prompt through to the handler that ends the run', async () => {
    vi.spyOn(actionRunners, 'apply').mockRejectedValue(promptAbort());
    await expect(runAction('apply', context)).rejects.toMatchObject({ name: 'ExitPromptError' });
    expect(lines).toEqual([]);
  });

  it('names the fix of a single-action run as its command', async () => {
    vi.spyOn(actionRunners, 'apply').mockImplementation(async () => endAction(1, { fix: 'unlock' }));
    await expect(runAction('apply', context)).resolves.toEqual({ code: 1 });
    expect(lines).toEqual(['  pnpm cella infra unlock: clear the lease a stopped run left']);
  });
});

describe('runAction in a menu session', () => {
  it('must not drop the operator back in the shell on a failure: it offers a retry, the fix by its menu name, and the menu', async () => {
    startMenuSession();
    const runner = vi.spyOn(actionRunners, 'apply').mockImplementation(async () => endAction(1, { fix: 'unlock' }));
    vi.mocked(whatNow).mockResolvedValueOnce('retry').mockResolvedValueOnce('unlock');

    await expect(runAction('apply', context)).resolves.toEqual({ code: 1, next: 'unlock' });
    expect(runner).toHaveBeenCalledTimes(2);
    expect(vi.mocked(whatNow).mock.calls[0]?.[0].map((row) => row.label)).toEqual(['Retry apply', 'unlock', '← Back to menu']);
  });

  it('returns to the menu on a Ctrl-C or an Esc at a prompt, and offers nothing', async () => {
    startMenuSession();
    vi.spyOn(actionRunners, 'apply').mockRejectedValueOnce(promptAbort());
    await expect(runAction('apply', context)).resolves.toEqual({ code: 130 });
    expect(lines).toEqual(['Back to the menu.']);
    vi.spyOn(actionRunners, 'apply').mockRejectedValueOnce(new PromptBack());
    await expect(runAction('apply', context)).resolves.toEqual({ code: 0, back: true });
    expect(whatNow).not.toHaveBeenCalled();
  });
});
