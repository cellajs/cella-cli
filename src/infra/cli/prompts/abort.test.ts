// review:unreviewed

import { stripVTControlCharacters } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { endOnPromptAbort } from './abort';

const isTerminal = process.stdin.isTTY;

afterEach(() => {
  process.stdin.isTTY = isTerminal;
  vi.restoreAllMocks();
});

describe('endOnPromptAbort', () => {
  /** Run the abort with recorded effects; the returned list is what happened, in order. */
  function run(state: { isTerminal: boolean; leaseHeld: boolean }): string[] {
    const order: string[] = [];
    process.stdin.isTTY = state.isTerminal;
    vi.spyOn(process, 'listenerCount').mockReturnValue(state.leaseHeld ? 1 : 0);
    vi.spyOn(console, 'info').mockImplementation((line: string) => order.push(`log:${stripVTControlCharacters(line).trim().split('\n')[0]}`));
    vi.spyOn(process, 'kill').mockImplementation(() => {
      order.push('interrupt');
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      order.push(`exit:${code}`);
      return undefined as never;
    });
    endOnPromptAbort();
    return order;
  }

  it('leaves with one line and exit 0 when the operator presses Ctrl-C at a prompt', () => {
    expect(run({ isTerminal: true, leaseHeld: false })).toEqual(['log:Cancelled.', 'exit:0']);
  });

  it('raises the interrupt while a stack lease is held, so the lock releases before the process ends', () => {
    expect(run({ isTerminal: true, leaseHeld: true })).toEqual(['log:Cancelled.', 'interrupt']);
  });

  it('fails the run when a prompt had no terminal to ask on', () => {
    expect(run({ isTerminal: false, leaseHeld: false })).toEqual([
      'log:✗ A prompt needed an answer and this run has no terminal to ask on.',
      'exit:1',
    ]);
    expect(run({ isTerminal: false, leaseHeld: true }).at(-1)).toBe('exit:1');
  });
});
