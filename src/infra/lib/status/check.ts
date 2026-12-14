// review:unreviewed

import { commitName, type RemoteRef } from '../deploy/target';
import { actionCommand, menuPath, type OperatorActionId } from '../operator-actions';
import type { ValueMaker } from '../runtime-secrets';
import type { Check, CheckStatus, NextAction, ProbeSession } from './types';

/** A next action that runs the operator action `id`, with `args` after its command. */
export function actionStep(id: OperatorActionId, description: string, args = ''): NextAction {
  return { description, command: `${actionCommand(id)}${args}`, action: id };
}

/** The local install and manage entrypoint. */
export const installAction: NextAction = {
  description: 'Run the infra CLI (install on a fresh stack, operator menu otherwise)',
  command: 'pnpm cella infra',
};
export const unlockAction = actionStep('unlock', `Clear the stale lease via "${menuPath('unlock')}" (only when no run is in progress)`);
export const dbCloseAction = actionStep('db-close', `Close the public DB endpoint via "${menuPath('db-close')}"`);

const valueWords: Record<ValueMaker, string> = {
  identities: 'Make the missing keys',
  apply: 'Make the missing values',
  env: 'Set the missing values',
};

/** Store the required values `maker` stores. */
export function valuesAction(maker: ValueMaker): NextAction {
  return actionStep(maker, `${valueWords[maker]} via "${menuPath(maker)}"`);
}

/** Deploy the environment's target: a scheduled run does once its target moves, this starts a run now. */
export function deployAction(mode: string): NextAction {
  return actionStep('deploy-now', `Start a run of ${mode}'s main job for its target`, ` --mode ${mode}`);
}

/** Read the last runs and the machines' boot accounts when a live service is wrong, then deploy again. */
export function diagAction(mode: string): NextAction {
  return actionStep('logs', "Read the last runs and the release's boot accounts, then start a run again", ` --mode ${mode} --machines`);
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

/** A check that needs a person: it ran, and found something. */
export function needsPerson(check: Pick<Check, 'status'>): boolean {
  return check.status !== 'ok' && check.status !== 'unknown';
}

/** The checks of the public services, without the primary service's components. */
export function serviceChecks(checks: readonly Check[]): Check[] {
  return checks.filter((check) => check.id.startsWith('live.') && check.id !== 'live.components');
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
export function check(id: string, title: string): CheckBuilder {
  const verdict =
    (status: CheckStatus): Verdict =>
    (detail, nextAction, subject) => ({ id, title, status, detail, ...(nextAction ? { nextAction } : {}), ...(subject ? { subject } : {}) });
  return { ok: verdict('ok'), warn: verdict('warn'), missing: verdict('missing'), error: verdict('error'), unknown: verdict('unknown') };
}

/** Evaluate a probe result read with the session's key: `unknown` without a key or
 *  when the gatherer left the value undefined (the probe could not run). */
export function probed<T>(
  builder: CheckBuilder,
  session: Pick<ProbeSession, 'key'>,
  value: T | undefined,
  unknownDetail: string,
  evaluate: (value: T) => Check,
): Check {
  if (!session.key) return builder.unknown('no Scaleway key available to this run (SCW_OBSERVER_*, SCW_* or AWS_*)');
  if (value === undefined) return builder.unknown(unknownDetail);
  return evaluate(value);
}
