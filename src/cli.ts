// review status:unreviewed

import process from 'node:process';
import { Command as CommanderCommand, Option } from 'commander';
import type { Command, CommandGroup, MenuContext } from './command';
import { commands } from './commands';
import { commandTitle, header, version } from './utils/display';
import { pickFromMenu } from './utils/menu';

/** A command with the options it parsed; `machineOutput` when one of them keeps stdout for the payload. */
export interface Selection {
  command: Command;
  options: unknown;
  machineOutput: boolean;
}

const groupHeadings: Record<CommandGroup, string> = {
  develop: 'Develop commands:',
  security: 'Security commands:',
  operate: 'Operate commands:',
  upstream: 'Upstream commands:',
  gate: 'Gate commands:',
};

/** The words of `argv` after the `--` that follows the command name. */
function wordsAfterDash(argv: string[], commandName: string): string[] {
  const dash = argv.indexOf('--', argv.indexOf(commandName));
  return dash === -1 ? [] : argv.slice(dash + 1);
}

function addCommand(program: CommanderCommand, declared: Command, argv: string[], pick: (selection: Selection) => void) {
  const jobs = declared.jobs.map(([name]) => name);
  const command = program.command(declared.name).description(declared.description).helpGroup(groupHeadings[declared.group]).showHelpAfterError();
  if (declared.handsOver) {
    const [words, description] = declared.passthrough ?? ['words', 'what the command parses itself'];
    command.helpOption(false).allowUnknownOption().allowExcessArguments().argument(`[${words}...]`, description);
    if (declared.help) command.configureHelp({ formatHelp: declared.help });
    // The words as typed, in order: the command parses them itself, `--help` included
    command.action(() => {
      const passthrough = argv.slice(argv.indexOf(declared.name, 2) + 1);
      const options = declared.parse({ job: undefined, operands: [], opts: {}, passthrough });
      pick({ command: declared, options, machineOutput: false });
    });
    return;
  }
  const jobLines = declared.jobs.map(([name, description], i) => `${name}${i === 0 ? ' (default)' : ''}: ${description}`);
  if (jobs.length > 0) command.argument('[job]', jobLines.join('\n'));
  // Commander takes one variadic argument, the last: the command's own words, else the words after `--`
  if (declared.operands) command.argument(...declared.operands);
  else if (declared.passthrough) command.argument(`[${declared.passthrough[0]}...]`, declared.passthrough[1]);
  const jobOptions: [Option, string][] = [];
  for (const [flags, description, job] of declared.options ?? []) {
    const option = new Option(flags, job ? `${job}: ${description}` : description);
    command.addOption(option);
    if (job) jobOptions.push([option, job]);
  }

  command.action((...args: unknown[]) => {
    const words = args
      .slice(0, command.registeredArguments.length)
      .flat()
      .filter((word) => typeof word === 'string');
    const opts: Record<string, unknown> = command.opts();
    // Commander puts the words after `--` among the operands; the job and operands are what comes before them
    const passthrough = wordsAfterDash(argv, declared.name);
    const before = words.slice(0, words.length - passthrough.length);
    const operands = jobs.length > 0 ? before.slice(1) : before;
    if (!declared.operands && operands.length > 0) {
      const hint = declared.passthrough ? '. a command to run goes after --' : '';
      throw new Error(`unexpected argument '${operands[0]}'${hint}`);
    }
    const job = jobs.length > 0 ? (before[0] ?? jobs[0]) : undefined;
    if (job !== undefined && !jobs.includes(job)) {
      throw new Error(`unknown job '${job}'. expected one of: ${jobs.join(', ')}`);
    }
    for (const [option, owner] of jobOptions) {
      if (opts[option.attributeName()] !== undefined && owner !== job) {
        throw new Error(`${option.long} goes with \`${declared.name} ${owner}\``);
      }
    }
    pick({
      command: declared,
      options: declared.parse({ job, operands, opts, passthrough }),
      machineOutput: declared.machineOutput?.some((name) => opts[name] === true || name === job) ?? false,
    });
  });
}

/**
 * The command `argv` names, parsed. Undefined for a bare `cella` in a terminal, which opens the menu; without a
 * terminal it prints the help. Commander throws a `CommanderError` for help, the version and a usage error.
 */
export function parseCommandLine(argv: string[]): Selection | undefined {
  const bare = argv.length <= 2;
  if (bare && process.stdin.isTTY && process.stdout.isTTY) return undefined;

  const program = new CommanderCommand('cella')
    .exitOverride()
    .version(version, '-v, --version', 'output the current version')
    .usage('[command] [options]')
    .helpOption('-h, --help', 'display help for a command')
    .showHelpAfterError('pnpm cella --help lists the commands')
    .addHelpText(
      'after',
      [
        '',
        'Examples:',
        '  $ cella testbed',
        '  $ cella testbed -- node cella/skills/verify/smoke-driver.mjs',
        '  $ cella bench get-me --short --isolated',
        '  $ cella a11y --states sign-in,home',
        '  $ cella a11y decide --file decisions.json',
        '  $ cella shoot settings',
        '  $ cella brand',
        '  $ cella i18n unused --json',
        '  $ cella i18n rename c:old_key c:new_key',
        '  $ cella analyze',
        '  $ cella analyze --json --scope risk',
        '  $ cella upgrade --track branch',
        '  $ cella upgrade --ref 4f7d87c',
        '  $ cella align run 20261001T2116-tailwind-class-conventions -- rewrite frontend/src',
        '  $ cella align mark 20261002T0614-config-switch --outcome code,owed',
        '  $ cella infra apply --mode production',
        '  $ cella audit',
        '  $ cella stats --since origin/main --md',
        '  $ cella adopt --fork raak --json',
        '  $ cella style frontend/src',
      ].join('\n'),
    );

  let selection: Selection | undefined;
  for (const command of commands) {
    addCommand(program, command, argv, (picked) => {
      selection = picked;
    });
  }
  if (bare) program.help();
  program.parse(argv);
  return selection;
}

/**
 * The command picked from the menu, with a job when it has several the menu can run. Esc or `← Back` at the job returns to the commands.
 * `start` is the command the pointer opens on.
 */
export async function promptForCommand(context: MenuContext, start?: string): Promise<Selection> {
  const entries = commands.filter((command) => command.group !== 'gate' && (command.inMenu?.(context) ?? true));
  // The help's groups in its order: commander lists a group where its first command is
  const groups = [...new Set(entries.map(({ group }) => group))].map((group) =>
    entries
      .filter((command) => command.group === group)
      .map(({ name, summary, handsOver }) => ({ value: name, label: handsOver ? `${name} ›` : name, description: summary })),
  );
  // A step back from a job pick returns the pointer to the command it left
  let pointer = start;
  while (true) {
    const picked = await pickFromMenu(groups, { title: commandTitle(), header: header(), start: pointer });
    pointer = picked;
    const command = entries.find((entry) => entry.name === picked);
    // Quit and Esc leave without a line, as the engine's menu does
    if (!command) process.exit(0);

    const parse = (job: string | undefined) => command.parse({ job, operands: [], opts: {}, passthrough: [], menu: true });
    // The menu passes no words: a job that needs them, such as `align show <id>`, runs from the command line only
    const runnable = command.jobs.filter(([job]) => {
      try {
        parse(job);
        return true;
      } catch {
        return false;
      }
    });
    if (runnable.length < 2) return { command, options: parse(runnable[0]?.[0]), machineOutput: false };
    const jobs = runnable.map(([name, description]) => ({ value: name, label: name, description }));
    const job = await pickFromMenu([jobs], { title: commandTitle(command.name), header: header(), back: true });
    if (job) return { command, options: parse(job), machineOutput: false };
  }
}
