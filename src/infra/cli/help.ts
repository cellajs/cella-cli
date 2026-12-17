// review:unreviewed

import { Help } from 'commander';
import { menuRows, moreSections, type OperatorActionId, operatorActions } from '../lib/operator-actions';

type Item = [term: string, text: string];

const runOptions: Item[] = [
  ['--mode <production|staging>', 'the environment; INFRA_MODE sets it too'],
  ['--once', 'leave after the first action chosen in the menu'],
  ['--defaults', 'take every optional default; required inputs are still asked'],
  ['-h, --help', 'display this help'],
];

const actionOptions: Item[] = [
  ['--json', 'status: the report as JSON on stdout, everything else on stderr'],
  ['--sha <sha>', "logs: the boot diagnostics of every machine of that release, with the builder's report"],
  ['--machines', 'logs: the newest boot diagnostics of each service'],
  ['--debug-provider', 'apply: keep the engine and provider log under cella/infra/.debug/'],
];

const actionItems = (ids: readonly OperatorActionId[]): Item[] => ids.map((id) => [id, operatorActions[id].summary]);

/** The tasks a person runs, with what each prints. */
const personTasks = {
  compose: 'the Compose file a deploy renders',
  description: 'with --mode <mode>: the app as the engine of that mode sees it',
  host: 'deploy, tick, compose or caddyfile, with --mode <mode>: the environment on one Docker host',
} as const;

/** The first words of `pnpm cella infra` a person runs as a task: the help lists them, and an app's docs test accepts each. */
export const documentedTasks: readonly string[] = Object.keys(personTasks);

/**
 * The page `cella help infra`, `cella infra help` and `cella infra <action> --help` print, 80 columns wide in Commander's layout: the
 * actions as the menu groups them, each with its summary, every flag the engine reads and the tasks a person runs. It reads no app config.
 */
export function infraHelp(): string {
  const help = Object.assign(new Help(), { helpWidth: 80 });
  const daily = Object.values(menuRows).flatMap((row) => (row === menuRows.more ? [] : row.actions));
  const sections: [heading: string, items: Item[]][] = [
    ['Options:', runOptions],
    ['Daily actions:', actionItems(daily)],
    ...Object.entries(moreSections).map(([name, ids]): [string, Item[]] => [`${name}:`, actionItems(ids)]),
    ['Options of one action:', actionOptions],
    ['Tasks a person runs:', Object.entries(personTasks)],
  ];
  const width = Math.max(...sections.flatMap(([, items]) => items.map(([term]) => term.length)));
  return [
    'Usage: cella infra [action] [options]',
    '',
    help.boxWrap("install, apply and deploy the app's environments; without an action the menu opens on the home screen", 80),
    '',
    ...sections.flatMap(([heading, items]) => [heading, ...items.map(([term, text]) => help.formatItem(term, width, text, help)), '']),
    help.boxWrap("Other first words are tasks, which the app's scripts and the main job run.", 80),
    '',
  ].join('\n');
}
