// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { type CliArgs, parseCliArgs } from './args';

const menu = { once: false, help: false };

describe('parseCliArgs', () => {
  it.each<[string[], CliArgs]>([
    [[], menu],
    [['--mode', 'staging'], { ...menu, mode: 'staging' }],
    [['status'], { ...menu, action: 'status' }],
    [['db-close', '--mode', 'production'], { ...menu, action: 'db-close', mode: 'production' }],
    // The value of --mode is never the action.
    [['--mode', 'production', 'apply'], { ...menu, action: 'apply', mode: 'production' }],
    [['--mode', 'status'], { ...menu, mode: 'status' }],
    [['runs'], { ...menu, unknownAction: 'runs' }],
    [['--once'], { ...menu, once: true }],
    [['help'], { ...menu, help: true }],
    [['--help'], { ...menu, help: true }],
    [['-h', 'apply'], { ...menu, help: true, action: 'apply' }],
    // The flags the actions read pass through.
    [['apply', '--debug-provider', '--defaults'], { ...menu, action: 'apply' }],
    [['apply', '--mode=staging'], { ...menu, action: 'apply', mode: 'staging' }],
    [['logs', '--sha=abc1234'], { ...menu, action: 'logs' }],
    // The menu takes a flag for the action it starts.
    [['--sha', 'abc1234'], menu],
    [['status', '--json'], { ...menu, action: 'status' }],
  ])('reads %j', (argv, args) => {
    expect(parseCliArgs(argv)).toEqual(args);
  });

  it.each([
    [['apply', '--mode=staging', '--yes'], "unknown option '--yes' for infra apply"],
    [['logs', '--sha'], "option '--sha' needs a value"],
    [['status', 'staging'], "unexpected word 'staging' after infra status"],
    // The run would take one of the two modes without a word.
    [['apply', '--mode', 'staging', '--mode', 'production'], "option '--mode' is given twice"],
    [['deploy-now', '--sha', 'abc1234'], "option '--sha' belongs to infra logs, not to infra deploy-now"],
    // The menu prints no report.
    [['--json'], "option '--json' belongs to infra status, not to infra"],
  ])('refuses %j', (argv, refusal) => {
    expect(parseCliArgs(argv).refusal).toBe(refusal);
  });
});
