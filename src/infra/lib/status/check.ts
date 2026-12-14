// review status:unreviewed

import { commitName, type RemoteRef } from '../deploy/target';
import { actionCommand, menuPath } from '../operator-actions';
import type { ValueMaker } from '../runtime-secrets';
import type { Check, CheckStatus, KeyTier, NextAction } from './types';

/** The local install and manage entrypoint. */
export const installAction: NextAction = {
  description: 'Run the infra CLI (install on a fresh stack, operator menu otherwise)',
  command: 'pnpm cella infra',
};
export const unlockAction: NextAction = {
  description: `Clear the stale lease via "${menuPath('unlock')}" (only when no run is in progress)`,
  command: actionCommand('unlock'),
};
export const dbCloseAction: NextAction = {
  description: `Close the public DB endpoint via "${menuPath('db-close')}"`,
  command: actionCommand('db-close'),
};

const valueWords: Record<ValueMaker, string> = {
  identities: 'Make the missing keys',
  apply: 'Make the missing values',
  env: 'Set the missing values',
};

/** Store the required values `maker` stores. */
export function valuesAction(maker: ValueMaker): NextAction {
  return { description: `${valueWords[maker]} via "${menuPath(maker)}"`, command: actionCommand(maker) };
}

/** Deploy the environment's target: a scheduled run does once its target moves, this starts a run now. */
export function deployAction(mode: string): NextAction {
  return { description: `Start a run of ${mode}'s main job for its target`, command: `${actionCommand('deploy-now')} --mode ${mode}` };
}

/** Read the last runs and the machines' boot accounts when a live service is wrong, then deploy again. */
export function diagAction(mode: string): NextAction {
  return {
    description: "Read the last runs and the release's boot accounts, then start a run again",
    command: `${actionCommand('logs')} --mode ${mode} --machines`,
  };
}

/** A check's detail with its subject named by its release: `deployed c19588d491` reads `deployed 0.34.0`. Only the subject's own forms change. */
export function nameSubject(check: Pick<Check, 'detail' | 'subject'>, refs: readonly RemoteRef[] | undefined): string {
  if (!check.subject) return check.detail;
  const name = commitName(refs, check.subject);
  return check.detail.replace(new RegExp(`\\b${check.subject.slice(0, 7)}[0-9a-f]*\\b`, 'g'), name);
}

/** What a screen row shows of a check: its headline, else its detail, with the subject named by its release. */
export function rowText(check: Pick<Check, 'detail' | 'headline' | 'subject'>, refs: readonly RemoteRef[] | undefined): string {
  return nameSubject({ detail: check.headline ?? check.detail, subject: check.subject }, refs);
}

export type Verdict = (detail: string, nextAction?: NextAction, subject?: string) => Check;
export interface CheckBuilder {
  ok: Verdict;
  warn: Verdict;
  missing: Verdict;
  error: Verdict;
  unknown: Verdict;
}

/** One verdict closure per status, so each check branch is a single call
 *  without repeating the object literal. */
export function check(id: string, title: string, key: KeyTier = 'none'): CheckBuilder {
  const verdict =
    (status: CheckStatus): Verdict =>
    (detail, nextAction, subject) => ({ id, title, status, detail, key, ...(nextAction ? { nextAction } : {}), ...(subject ? { subject } : {}) });
  return { ok: verdict('ok'), warn: verdict('warn'), missing: verdict('missing'), error: verdict('error'), unknown: verdict('unknown') };
}

/** Evaluate a `scaleway`-tier probe result: `unknown` without a key or
 *  when the gatherer left the value undefined (the probe could not run). */
export function probed<T>(
  builder: CheckBuilder,
  scalewayKeyAvailable: boolean,
  value: T | undefined,
  unknownDetail: string,
  evaluate: (value: T) => Check,
): Check {
  if (!scalewayKeyAvailable) return builder.unknown('no Scaleway key available to this run (SCW_OBSERVER_*, SCW_* or AWS_*)');
  if (value === undefined) return builder.unknown(unknownDetail);
  return evaluate(value);
}
