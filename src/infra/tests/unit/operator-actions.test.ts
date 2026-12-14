// review status:unreviewed

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { documentedTasks } from '../../cli/help';
import {
  actionCommand,
  isOperatorActionId,
  type MenuRowId,
  menuRow,
  menuRows,
  type OperatorActionId,
  operatorActions,
} from '../../lib/operator-actions';

const infraRoot = path.resolve(import.meta.dirname, '../..');
const repoRoot = path.resolve(infraRoot, '..');

const ids = Object.keys(operatorActions) as OperatorActionId[];
const rowIds = Object.keys(menuRows) as MenuRowId[];
const rowLabels = rowIds.map((id) => menuRow(id).label);

/** The engine's own docs; the template checks its docs against the same table. */
const docs = ['infra/README.md', 'infra/tasks/README.md'];

describe('operator action table', () => {
  it('uses command-shaped ids: lowercase words joined by hyphens', () => {
    for (const id of ids) expect(id).toMatch(/^[a-z]+(-[a-z]+)*$/);
    expect(isOperatorActionId('apply')).toBe(true);
    expect(isOperatorActionId('toString')).toBe(false);
    expect(actionCommand('db-close')).toBe('pnpm cella infra db-close');
  });
});

describe('menu rows', () => {
  it('lists only actions that exist, each in one row', () => {
    const listed = rowIds.flatMap((id) => [...menuRow(id).actions]);
    for (const action of listed) expect(ids).toContain(action);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('gives every action a row, so nothing is reached by its command alone', () => {
    const listed = new Set(rowIds.flatMap((id) => [...menuRow(id).actions]));
    expect(ids.filter((id) => !listed.has(id))).toEqual([]);
  });
});

describe('one name per action', () => {
  it('points the docs at menu entries and commands that exist', () => {
    const known = new Set<string>([...ids, ...rowLabels]);
    const unknown: string[] = [];
    for (const file of docs) {
      const text = readFileSync(path.join(repoRoot, file), 'utf8');
      // `pnpm cella infra` → **Row** (→ **Action**), and the command form `pnpm cella infra <action or task>`.
      for (const match of text.matchAll(/`pnpm cella infra` → \*\*([^*]+)\*\*(?: → \*\*([^*]+)\*\*)?/g)) {
        for (const name of [match[1], match[2]]) if (name && !known.has(name)) unknown.push(`${file}: ${name}`);
      }
      for (const match of text.matchAll(/pnpm cella infra ([a-z][a-z-]*)/g)) {
        const word = match[1] ?? '';
        if (word !== 'help' && !isOperatorActionId(word) && !documentedTasks.includes(word)) unknown.push(`${file}: pnpm cella infra ${word}`);
      }
    }
    expect(unknown).toEqual([]);
  });
});
