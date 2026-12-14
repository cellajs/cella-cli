// review status:unreviewed

import { createPrompt, isEnterKey, makeTheme, type Status, useKeypress, usePrefix, useState } from '@inquirer/core';
import type { KeyPair } from '../../lib/scaleway/operator-identity';
import { pc } from '../../lib/utils/cli-output';
import { withBack } from './back';
import { maskedSecret, maskSecret } from './masked-secret';

/** An access key as Scaleway issues them: `SCW` and 17 capitals or digits. The example is the placeholder of the prompt. */
export const accessKeyExample = 'SCWXXXXXXXXXXXXXXXXX';
/** The console page that makes a key of a user or of an application. */
const apiKeysUrl = 'https://console.scaleway.com/iam/api-keys';
const accessKeyPattern = /^SCW[A-Z0-9]{17}$/;
const accessKeyStartPattern = /^(S|SC|SCW[A-Z0-9]*)$/;
const secretKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Why a value is no access key, or undefined when it has the form of one. */
export function accessKeyFault(value: string): string | undefined {
  if (value.length === 0) return 'Paste the access key.';
  if (!value.startsWith('SCW')) return `An access key starts with SCW, as ${accessKeyExample} does.`;
  if (value.length !== accessKeyExample.length) return `An access key has ${accessKeyExample.length} characters, this one ${value.length}.`;
  if (!accessKeyPattern.test(value)) return 'An access key holds capitals and digits only.';
  return undefined;
}

/** Why a value is no secret key, or undefined when it has the form of one: a UUID. */
export function secretKeyFault(value: string): string | undefined {
  if (value.length === 0) return 'Paste the secret key.';
  if (!secretKeyPattern.test(value))
    return `A secret key is a UUID of 36 characters (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx), this value has ${value.length}.`;
  return undefined;
}

/** What the prompt shows after the value while it is typed: how far a key is, or the check mark once it has the form of one. */
export function accessKeyProgress(value: string): string {
  if (value.length === 0) return '';
  return accessKeyFault(value) ? `${value.length} of ${accessKeyExample.length}` : '✓';
}

interface AccessKeyConfig {
  message: string;
}

/**
 * The access key prompt: the example key as placeholder while nothing is typed, the count of characters while a key is typed, and a check
 * mark once it has the form of one. A value that cannot become an access key shows as a mask, since it may be the secret key pasted first.
 * Enter with another form says what is wrong and keeps the value.
 */
const accessKeyPrompt = createPrompt<string, AccessKeyConfig>((config, done) => {
  const theme = makeTheme();
  const [status, setStatus] = useState<Status>('idle');
  const [errorMsg, setError] = useState<string>();
  const [value, setValue] = useState('');
  const prefix = usePrefix({ status, theme });

  useKeypress((key, rl) => {
    if (status !== 'idle') return;
    if (isEnterKey(key)) {
      const trimmed = value.trim();
      const fault = accessKeyFault(trimmed);
      if (fault) {
        rl.write(value);
        setError(fault);
        return;
      }
      setStatus('done');
      done(trimmed);
    } else {
      setValue(rl.line);
      setError(undefined);
    }
  });

  const message = theme.style.message(config.message, status);
  if (status === 'done') return `${prefix} ${message} ${theme.style.answer(value.trim())}`;
  const trimmed = value.trim();
  const shown = value.length === 0 ? pc.dim(accessKeyExample) : accessKeyStartPattern.test(trimmed) ? value : maskSecret(value);
  const progress = accessKeyProgress(trimmed);
  const line = `${prefix} ${message} ${shown}${progress ? ` ${progress === '✓' ? pc.green(progress) : pc.dim(progress)}` : ''}`;
  const hint = secretKeyPattern.test(trimmed)
    ? 'This has the form of the secret key: the access key, which starts with SCW, is asked first.'
    : errorMsg;
  return [line, hint ? theme.style.error(hint) : ''];
});

export interface KeyPairPromptOptions {
  /** The key's name in both prompts: `Operator key`, `Owner key`. */
  label: string;
  /** Where the key comes from, printed once above the prompts. */
  howto: string;
}

/**
 * Both halves of a Scaleway key: the where-to line, the access key with its placeholder and form check, then the secret key masked with
 * its own form check. Esc at either half steps back from the key as one step.
 */
export async function keyPairPrompt(opts: KeyPairPromptOptions): Promise<KeyPair> {
  console.info(`\n  ${pc.dim(opts.howto)}\n  ${pc.dim('Console:')} ${pc.underline(apiKeysUrl)}\n`);
  const accessKey = await withBack((context) => accessKeyPrompt({ message: opts.label }, context));
  const secretKey = (await maskedSecret({ message: `${opts.label}, secret`, validate: (value) => secretKeyFault(value.trim()) ?? true })).trim();
  return { accessKey, secretKey };
}
