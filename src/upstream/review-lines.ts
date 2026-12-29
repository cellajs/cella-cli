// review:unreviewed

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isReviewable, markLineIndex, startsMark } from '../review/review-line';
import { spinnerText } from '../utils/display';
import { git } from '../utils/git';
import type { AnalyzedFile } from './model';

const isConflictStart = (line: string) => line.startsWith('<<<<<<< ');

/** The app's review line of a file at HEAD; undefined when HEAD has no such file or the file no review line. */
async function readAppMark(repoRoot: string, appPath: string, file: string): Promise<string | undefined> {
  const text = await git(['show', `HEAD:${appPath}`], repoRoot).catch(() => undefined);
  if (text === undefined) return undefined;
  const lines = text.split('\n');
  const line = lines[markLineIndex(lines, file)];
  return startsMark(line, file) ? line : undefined;
}

/** The lines with each conflict between two review lines resolved to the app's side; undefined when there is none. */
function resolveMarkConflicts(lines: string[], file: string): string[] | undefined {
  const resolved: string[] = [];
  let changed = false;
  for (let at = 0; at < lines.length; at += 1) {
    if (!isConflictStart(lines[at])) {
      resolved.push(lines[at]);
      continue;
    }
    const separator = lines.indexOf('=======', at);
    const end = lines.findIndex((line, index) => index > separator && line.startsWith('>>>>>>> '));
    if (separator === -1 || end === -1) return undefined;
    // A diff3 conflict holds the base's side between the app's and the separator
    const baseAt = lines.findIndex((line, index) => index > at && index < separator && line.startsWith('||||||| '));
    const ours = lines.slice(at + 1, baseAt === -1 ? separator : baseAt);
    const marksOnly = ours.length > 0 && [...ours, ...lines.slice(separator + 1, end)].every((line) => startsMark(line, file));
    resolved.push(...(marksOnly ? ours : lines.slice(at, end + 1)));
    changed ||= marksOnly;
    at = end;
  }
  return changed ? resolved : undefined;
}

/**
 * Give each file both sides changed the app's review line back after the merge: the line records what a person read of
 * the app's copy, and upstream's line never covered the merged one. A conflict between two review lines resolves to the
 * app's, and a file left with no other conflict is staged. Where a moved file was not merged (`isApart`), the new path
 * holds one side's file, which keeps its own line.
 */
export async function keepAppReviewLines(repoRoot: string, files: AnalyzedFile[], isApart: (file: AnalyzedFile) => boolean): Promise<void> {
  spinnerText("keeping the app's review lines...");
  for (const file of files) {
    if (file.resolution !== 'merge' || !isReviewable(file.path)) continue;
    const merged = file.movedTo ?? file.path;
    const appMark = await readAppMark(repoRoot, file.movedTo ?? file.renamedFrom ?? file.path, merged);
    if (!appMark) continue;
    const path = join(repoRoot, merged);
    const text = await readFile(path, 'utf8').catch(() => undefined);
    if (text === undefined) continue;

    const lines = text.split('\n');
    const at = markLineIndex(lines, merged);
    const kept = lines.some(isConflictStart)
      ? resolveMarkConflicts(lines, merged)
      : !isApart(file) && startsMark(lines[at], merged) && lines[at] !== appMark
        ? lines.with(at, appMark)
        : undefined;
    if (!kept) continue;
    await writeFile(path, kept.join('\n'));
    if (!kept.some(isConflictStart)) await git(['add', '--', merged], repoRoot);
  }
}
