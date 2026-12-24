// review:unreviewed

import type { KeyPair } from '../lib/scaleway/operator-keys';

/**
 * What the operator typed in this run of the CLI, and what the run found out, so a menu session asks for each secret once. It lives in this
 * process's memory only: nothing is written to a file, the environment or the keychain, and it ends when the CLI exits.
 */
const session: {
  ownerKey?: KeyPair;
  operatorKey?: KeyPair;
  /** The operator key was created by this run's install: IAM may reject it until its policy holds. */
  operatorKeyCreated?: boolean;
  /** The run shows the menu: an action that fails or is stopped returns to it. */
  menu?: boolean;
  /** The environment this run works on, once it is resolved. */
  environment?: string;
  /** The inputs the running action took, by prompt id: a step back or a retry offers each as its default. */
  inputs: Map<string, string | boolean>;
} = { inputs: new Map() };

/** Keep the environment this run works on: a command a message names then carries it. */
export function rememberEnvironment(environment: string): void {
  session.environment = environment;
}

/** The environment this run works on; undefined before it is resolved. */
export function runEnvironment(): string | undefined {
  return session.environment;
}

/** Keep an Owner API key that passed its validation. */
export function rememberOwnerKey(pair: KeyPair): void {
  session.ownerKey = { accessKey: pair.accessKey, secretKey: pair.secretKey };
}

/** The Owner API key typed earlier in this run. The caller validates it again: it may have been revoked since. */
export function rememberedOwnerKey(): KeyPair | undefined {
  return session.ownerKey;
}

/** Drop the Owner API key, so the next privileged action asks for one: a key that failed its validation must not be offered again. */
export function forgetOwnerKey(): void {
  session.ownerKey = undefined;
}

/** Keep the operator key once Scaleway took it, or once the install created it: it serves every action of the session. */
export function rememberOperatorKey(pair: KeyPair, opts: { created?: boolean } = {}): void {
  session.operatorKey = { accessKey: pair.accessKey, secretKey: pair.secretKey };
  session.operatorKeyCreated = opts.created === true;
}

/** True when the remembered operator key was created in this run and Scaleway has not taken it yet. */
export function operatorKeyCreatedThisRun(): boolean {
  return session.operatorKeyCreated === true;
}

/** The operator key typed earlier in this run. */
export function rememberedOperatorKey(): KeyPair | undefined {
  return session.operatorKey;
}

/** Drop the operator key, so the next action asks again: one that Scaleway rejected must not be offered again. */
export function forgetOperatorKey(): void {
  session.operatorKey = undefined;
  session.operatorKeyCreated = undefined;
}

/** Mark this run as a menu session: a failed or stopped action returns to the menu with the keys kept. */
export function startMenuSession(): void {
  session.menu = true;
}

/** True once the run shows the menu; false for `pnpm cella infra <action>`, `--once` and a first install. */
export function inMenuSession(): boolean {
  return session.menu === true;
}

/** Keep the input to the prompt `id` until the running action ends. */
export function rememberInput(id: string, value: string | boolean): void {
  session.inputs.set(id, value);
}

/** The input given to the prompt `id` earlier in the running action, for its default. */
export function recalledInput(id: string): string | boolean | undefined {
  return session.inputs.get(id);
}

/** Drop the running action's inputs once it ends: the next action asks with the prompts' own defaults. */
export function forgetInputs(): void {
  session.inputs.clear();
}

/**
 * Drop everything the session holds, as the package menu does when it takes the run back: the next entry asks for each key again.
 * @returns the names of the keys it held (`operator`, `Owner`)
 */
export function forgetSession(): string[] {
  const held = [session.operatorKey && 'operator', session.ownerKey && 'Owner'].filter((name) => typeof name === 'string');
  session.ownerKey = undefined;
  session.operatorKey = undefined;
  session.operatorKeyCreated = undefined;
  session.menu = undefined;
  session.environment = undefined;
  session.inputs.clear();
  return held;
}
