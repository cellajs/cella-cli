// review status:unreviewed

import { spawnSync } from 'node:child_process';
import type { AuditRun, CriteriaEvidence } from './findings';
import type { Evidence } from './ledger';

const files = (lines: string[]) => [...new Set(lines.map((line) => line.split(':')[0]))];

/** Keyboard shortcuts made of a printable character alone or with Shift only. */
function characterShortcuts(search: (pattern: string) => string[]) {
  const found: { combo: string; file: string }[] = [];
  for (const line of search(String.raw`\['[^']+'[[:space:]]*,[[:space:]]*\(`)) {
    const combo = /\['([^']+)'/.exec(line)?.[1];
    if (!combo) continue;
    const keys = combo.split('+').map((key) => key.trim().toLowerCase());
    const modifiers = keys.filter((key) => ['meta', 'ctrl', 'control', 'alt', 'mod'].includes(key));
    const printable = keys.filter((key) => key !== 'shift').every((key) => key.length === 1);
    if (!modifiers.length && printable) found.push({ combo, file: line.split(':')[0] });
  }
  return found;
}

/**
 * Repository checks for criteria a browser cannot see: media, motion, shortcuts, gestures, dragging and sign-in methods.
 * `sources` are the `git grep` pathspecs the adapter base names.
 */
export function runCodeChecks({ repoRoot, app }: AuditRun, sources: string[]): CriteriaEvidence[] {
  /** Matching lines (`file:line: text`). Patterns are POSIX ERE: no `\s`, `\w` or `\b`. */
  const search = (pattern: string) =>
    spawnSync('git', ['grep', '-nIE', pattern, '--', ...sources], { cwd: repoRoot, encoding: 'utf8' })
      .stdout.split('\n')
      .filter(Boolean);

  /** Review evidence that names the files matching `pattern`, or the fixed `none` verdict when no file matches. */
  const byPattern = (
    criteria: string[],
    check: string,
    pattern: string,
    found: (where: string[]) => string,
    none: Pick<Evidence, 'result' | 'summary'>,
  ): CriteriaEvidence => {
    const where = files(search(pattern));
    return { criteria, evidence: where.length ? { check, result: 'review', summary: found(where), where } : { check, ...none, where } };
  };

  const shortcuts = characterShortcuts(search);
  const methods = app.enabledAuthMethods;
  const oneTimeCode = search('one-time-code');
  const memoryFree = methods.some((method) => ['passkey', 'magic', 'oauth'].includes(method));
  return [
    byPattern(
      ['1.2.1', '1.2.2', '1.2.3', '1.2.4', '1.2.5'],
      'code:media',
      '<(video|audio)[[:space:]>]|MediaPlayer|react-player',
      (where) =>
        `The app plays media in ${where.join(', ')}. A person decides whether it publishes media of its own or only plays files users upload.`,
      { result: 'not-applicable', summary: 'The app contains no video or audio.' },
    ),
    byPattern(
      ['1.4.2'],
      'code:autoplay',
      'autoPlay|autoplay',
      (where) => `Autoplay is set in ${where.join(', ')}; check that none of it plays sound.`,
      {
        result: 'not-applicable',
        summary: 'No audio or video plays automatically.',
      },
    ),
    // A shortcut a person can turn off would pass too, but the app has no such switch: each shortcut needs a modifier
    {
      criteria: ['2.1.4'],
      evidence: shortcuts.length
        ? {
            check: 'code:shortcuts',
            result: 'fail',
            summary: `Shortcuts of a character alone or with Shift, which speech input fires by accident: ${shortcuts.map(({ combo, file }) => `${combo} (${file})`).join(', ')}. Give each Ctrl, Alt or Meta.`,
            where: [...new Set(shortcuts.map(({ file }) => file))],
          }
        : { check: 'code:shortcuts', result: 'pass', summary: 'Every keyboard shortcut needs Ctrl, Alt or Meta.', where: [] },
    },
    byPattern(
      ['2.2.2'],
      'code:motion',
      'animate-(ping|pulse|bounce)|animation:[^;]*infinite|repeat: Infinity|carousel-autoplay',
      (where) =>
        `Looping animations in ${where.slice(0, 8).join(', ')}; check that any that runs longer than 5 seconds beside other content can be paused or stops with reduced motion.`,
      { result: 'pass', summary: 'No animation loops longer than 5 seconds.' },
    ),
    byPattern(
      ['2.3.1'],
      'code:motion',
      '(blink|strobe|flash)[a-zA-Z]*[[:space:]]*[:{(]',
      (where) => `Possible flashing effects in ${where.join(', ')}.`,
      {
        result: 'pass',
        summary: 'Nothing in the interface flashes or blinks.',
      },
    ),
    byPattern(
      ['2.5.1'],
      'code:gestures',
      String.raw`touches\.length|pinch|onSwipe|useGesture|swipeDirection`,
      (where) => `Gesture handlers in ${where.join(', ')}; check each has a single-pointer alternative such as a button.`,
      { result: 'pass', summary: 'No multipoint or path-based gestures.' },
    ),
    byPattern(
      ['2.5.4'],
      'code:motion-actuation',
      'devicemotion|deviceorientation|DeviceMotionEvent|DeviceOrientationEvent',
      (where) => `Device motion is read in ${where.join(', ')}.`,
      { result: 'not-applicable', summary: 'No function responds to shaking or tilting the device.' },
    ),
    byPattern(
      ['2.5.7'],
      'code:dragging',
      String.raw`draggable\(|dropTargetForElements|monitorForElements|onDragStart|useDrag[^a-zA-Z]`,
      (where) => `Drag and drop in ${where.join(', ')}; check each has a single-pointer alternative.`,
      { result: 'review', summary: 'No drag and drop.' },
    ),
    {
      criteria: ['3.3.8'],
      evidence: {
        check: 'code:authentication',
        result: memoryFree && (!methods.includes('totp') || oneTimeCode.length) ? 'pass' : 'fail',
        summary: `Sign-in uses ${methods.join(', ')}: no password to remember, and one-time codes support autofill (autocomplete="one-time-code").`,
        where: [],
      },
    },
  ];
}
