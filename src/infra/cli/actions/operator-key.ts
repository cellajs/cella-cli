// review:unreviewed

import { setTimeout as sleep } from 'node:timers/promises';
import { describeKey, durableKeyLife, endingKeyMinutes, type KeyDescription, type KeyPair } from '../../lib/scaleway/operator-keys';
import { type AppPrincipalNames, appPrincipalNames } from '../../lib/scaleway/principals';
import { findGroup } from '../../lib/scaleway/scaleway-iam';
import { scwErrorStatus, scwGaveNoVerdict } from '../../lib/scaleway/scw-fetch';
import { crossMark, pc, withSpinner } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { keyPairPrompt } from '../prompts/key-pair';
import { keptKeyNote, leaveChoice, leaveRow, type WayOut, whatNow } from '../prompts/what-now';
import { forgetOperatorKey, operatorKeyCreatedThisRun, rememberedOperatorKey, rememberOperatorKey } from '../session';
import { endAction, type InfraContext, pointTo } from '../shared';

type StackRef = Pick<InfraContext, 'appConfig' | 'environment' | 'projectId'>;

/** Where a person makes the key a session takes, for every rejection that sends them there. */
export function operatorKeyHowto(names: AppPrincipalNames): string {
  return `Make one in the console: IAM → API keys → Generate, with '${names.operator}' as its bearer, expiring in an hour; or your own key as a member of '${names.operators}', with the same expiration.`;
}

/**
 * Why Scaleway rejected the key pasted at the prompt, in words the operator can act on. A 401 is a key Scaleway does not know; a 403 is a
 * key that reads no IAM, so it is neither the operator application's nor an operators group member's.
 */
function rejectionLines(opts: { status: number | undefined; detail: string; names: AppPrincipalNames }): string[] {
  const { names } = opts;
  if (opts.status === 401) return ['Scaleway does not know that secret key.', operatorKeyHowto(names)];
  if (opts.status === 404) return ['Scaleway knows no such access key.', operatorKeyHowto(names)];
  if (opts.status !== 403) return [`Scaleway did not take the key: ${opts.detail}`];
  return [
    `Scaleway rejected the key (403): it reads no IAM, so it is no key of '${names.operator}' and none of a member of '${names.operators}'.`,
    `Made it a few minutes ago? Its access can take a few minutes to hold. The organization Owner makes both: ${pointTo('operators')}.`,
  ];
}

/** What a described key may unlock: the session in its organization, or nothing, with the reason. */
type BearerVerdict = { organizationId: string } | { rejection: string };

/**
 * Whether a described key unlocks the session: it is the operator application's or a user's who is in the operators group, it ends
 * within a day (`durableKeyLife`) and not within the action it starts (`endingKeyMinutes`). The group is read with the key itself, which
 * the group's policy lets it do.
 */
async function bearerVerdict(desc: KeyDescription, pair: KeyPair, names: AppPrincipalNames): Promise<BearerVerdict> {
  const { organizationId } = desc;
  if (!organizationId) return { rejection: `${pair.accessKey} names no organization.` };
  if (desc.bearer === 'application') {
    if (desc.name !== names.operator) {
      return { rejection: `${pair.accessKey} is a key of '${desc.name}', not of '${names.operator}'. ${operatorKeyHowto(names)}` };
    }
  } else {
    // A read Scaleway did not respond to is no verdict on the key: it goes to the caller, which keeps the key.
    const group = await findGroup(pair, organizationId, names.operators).catch((error: unknown) => {
      if (scwGaveNoVerdict(error)) throw error;
      return undefined;
    });
    if (!group) {
      return {
        rejection: `The app has no operators group ('${names.operators}') that ${desc.name} could be in, or the key cannot read it. The organization Owner makes it: ${pointTo('operators')}.`,
      };
    }
    if (!(group.user_ids ?? []).includes(desc.bearerId)) {
      return {
        rejection: `${desc.name} is no member of '${names.operators}': the organization Owner adds members in the console (IAM → Groups → ${names.operators}), or paste a key of '${names.operator}'.`,
      };
    }
  }
  const life = durableKeyLife(desc);
  if (life) {
    return {
      rejection: `${pair.accessKey} would work ${life}, and a key that leaks must die within the day, so the session rejects it. ${operatorKeyHowto(names)}`,
    };
  }
  const minutes = endingKeyMinutes(desc);
  if (minutes !== undefined) {
    return {
      rejection: `${pair.accessKey} ends in ${minutes} min, and an action must not lose its key halfway, so the session rejects it. ${operatorKeyHowto(names)}`,
    };
  }
  return { organizationId };
}

/** Reads of a key the install created after the first, and the pause before each: IAM rejects a new key until its policy holds, about a minute. */
const createdKeyRetries = 6;
const createdKeyPauseMs = 10_000;

/** Describe a key created in this run, reading it again on a 401 or 403 while it is that new. */
function describeCreatedKey(pair: KeyPair): Promise<KeyDescription> {
  return withSpinner('Waiting for the new key to hold', async () => {
    for (let retry = 0; ; retry++) {
      try {
        return await describeKey(pair);
      } catch (error) {
        const status = scwErrorStatus(error);
        if (retry === createdKeyRetries || (status !== 401 && status !== 403)) throw error;
        await sleep(createdKeyPauseMs);
      }
    }
  });
}

/** What Scaleway said of a key: the organization it unlocks, or why not, and whether that was a verdict on the key. */
type Judgement = { organizationId: string } | { lines: string[]; rejected: boolean; status?: number };

/** Ask Scaleway who bears the key and whether that bearer unlocks the session. */
async function judgeKey(pair: KeyPair, names: AppPrincipalNames): Promise<Judgement> {
  try {
    const desc = operatorKeyCreatedThisRun() ? await describeCreatedKey(pair) : await describeKey(pair);
    const verdict = await bearerVerdict(desc, pair, names);
    return 'rejection' in verdict ? { lines: [verdict.rejection], rejected: true } : verdict;
  } catch (error) {
    if (scwGaveNoVerdict(error)) {
      return { lines: [`Could not reach Scaleway: ${errorMessage(error)}`, 'Scaleway did not reject the key: it never responded.'], rejected: false };
    }
    const status = scwErrorStatus(error);
    return { lines: rejectionLines({ status, detail: errorMessage(error), names }), rejected: true, status };
  }
}

/** How long the wait row of a rejected key waits before the key is read again: about as long as a new policy takes to hold. */
const settleWaitMs = 30_000;

type KeyWayOut = 'wait' | 'another' | 'retry' | typeof leaveChoice;

/**
 * Ask what to do with a key Scaleway did not take. A rejected key is dropped. A 403 may be a policy that has not held yet: waiting comes
 * first. A key Scaleway gave no verdict on is read again.
 */
function keyWaysOut(judged: { rejected: boolean; status?: number }): Promise<KeyWayOut> {
  const rows: Array<WayOut<KeyWayOut>> = judged.rejected
    ? [
        ...(judged.status === 403
          ? [
              {
                value: 'wait',
                label: 'Wait 30 s and retry',
                description: 'Check this key again in 30 s, without pasting it again.',
              } as const,
            ]
          : []),
        { value: 'another', label: 'Use another operator key', description: 'Paste another key; the action goes on from here.' },
      ]
    : [{ value: 'retry', label: 'Retry', description: 'Check the same key again, once your connection or Scaleway is back.' }];
  const note = judged.rejected
    ? judged.status === 403
      ? 'Scaleway rejected this key: it is forgotten unless you wait and retry.'
      : undefined
    : keptKeyNote();
  return whatNow([...rows, leaveRow()], note);
}

/** The operator key a run holds: it ends within the day, writes no IAM, and is kept in memory for the session. */
export interface OperatorKey extends KeyPair {
  organizationId: string;
}

/**
 * The key every privileged action runs on: a one-day key of the operator application, or of a member of the operators group, pasted once
 * per session or created by an install's Owner moment, and kept in this process's memory. It holds no IAM write: it creates no key.
 * It ends by itself within the day, and nothing is left to revoke when the action ends. An Owner key never runs one, as the buckets
 * admit no Owner; an app without operators gets them from `operators` or its install, with an Owner API key.
 *
 * Both halves are typed once per run. The key is proven by asking IAM who bears it, with the key itself: that names the application or
 * the user and its organization, and needs no right beyond the IAM read the operators hold. A key Scaleway rejects is dropped and another
 * is asked for in place; one it gave no verdict on is kept and read again.
 */
export async function acquireOperatorKey(stack: StackRef): Promise<OperatorKey> {
  const names = appPrincipalNames(stack.appConfig.appSlug);
  let pair = rememberedOperatorKey();
  for (;;) {
    pair ??= await keyPairPrompt({ label: 'Operator key', howto: `Paste a key of '${names.operator}' that expires today.` });
    const judged = await judgeKey(pair, names);
    if ('organizationId' in judged) {
      rememberOperatorKey(pair);
      return { accessKey: pair.accessKey, secretKey: pair.secretKey, organizationId: judged.organizationId };
    }
    if (judged.rejected) forgetOperatorKey();
    const [first, ...rest] = judged.lines;
    console.error(`${crossMark} ${first}`);
    for (const line of rest) console.error(`  ${pc.dim(line)}`);
    const picked = await keyWaysOut(judged);
    if (picked === leaveChoice) return endAction(1, { left: true });
    if (picked === 'wait') await withSpinner('Waiting 30 s for the key to hold', () => sleep(settleWaitMs));
    if (picked === 'another') pair = undefined;
  }
}
