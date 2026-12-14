// review status:unreviewed

import { Document, isScalar, isSeq, visit } from 'yaml';
import { variableName } from '../lib/description/schema';
import { machineComposeFile } from './compose';
import type { ComposeFile, ComposeService } from './types';

/** The file's header, whose first line names the command that prints the file. */
const generatedHeader = (printedBy: string): string =>
  [
    `# Rendered from cella/infra/description.yml by the deploy engine: \`${printedBy}\` prints it.`,
    '# The deploy machinery and its rationale ship in @cellajs/cli (src/infra/compose/infrastructure.ts).',
  ].join('\n');

/** A Compose placeholder as the engine writes one: `${NAME}` or `${NAME:-fallback}`. */
const placeholder = new RegExp(String.raw`\$\{${variableName}(?::-[^$}]*)?\}`, 'g');

/** The keys under which the engine writes placeholders into a value: an image reference, and the agent's command and mounts. */
const placeholderKeys = new Set(['image', 'command', 'volumes']);

/** Where a value sits: its key, and the key of the mapping that holds it. */
interface Place {
  key: string;
  parent: string | undefined;
}

/**
 * Whether the engine wrote each `$` of a value: as placeholders under an image, command or mounts key, or as the one placeholder of an
 * `environment` value that names its own variable, which the static env fills.
 */
function engineDollars(v: string, { key, parent }: Place): boolean {
  if (parent === 'environment') return v.match(new RegExp(String.raw`^\$\{(${variableName})(?::-[^$}]*)?\}$`))?.[1] === key;
  return placeholderKeys.has(key) && !v.replace(placeholder, '').includes('$');
}

/** Keys whose list renders inline: a service's `profiles` and its health check's `test`. */
const flowKeys = new Set(['profiles', 'test']);

function refuseDollar(text: string): never {
  throw new Error(`compose synth: refused ${JSON.stringify(text)}, which holds a $ the engine did not write: Compose would interpolate it`);
}

/**
 * Refuses a `$` the engine did not write anywhere under a mapping, keys included.
 * @param parent the key of the mapping, which `engineDollars` reads; undefined for a service block
 */
function refuseDollars(mapping: object, parent: string | undefined): void {
  for (const [key, value] of Object.entries(mapping)) {
    if (key.includes('$')) refuseDollar(key);
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === 'object' && item !== null) refuseDollars(item, key);
      else if (typeof item === 'string' && item.includes('$') && !engineDollars(item, { key, parent })) refuseDollar(item);
    }
  }
}

/** A service's top-level keys in the order they render, as placements add keys to a block after it is assembled. */
const serviceKeyOrder = [
  'image',
  'pull_policy',
  'profiles',
  'depends_on',
  'restart',
  'command',
  'network_mode',
  'cap_drop',
  'cap_add',
  'security_opt',
  'volumes',
  'ports',
  'networks',
  'stop_grace_period',
  'env_file',
  'environment',
  'healthcheck',
];

/** A service block with its top-level keys in `serviceKeyOrder`; a key outside the list keeps its place after them. */
function inKeyOrder(svc: ComposeService): Record<string, unknown> {
  const rank = (key: string) => {
    const index = serviceKeyOrder.indexOf(key);
    return index === -1 ? serviceKeyOrder.length : index;
  };
  return Object.fromEntries(Object.entries(svc).sort(([a], [b]) => rank(a) - rank(b)));
}

/**
 * Render a ComposeFile to deterministic YAML text.
 * @param printedBy the command that prints the file, which its header names
 */
export function renderCompose(file: ComposeFile, printedBy = 'cella infra compose'): string {
  for (const name of [...Object.keys(file.services), ...(file.volumes ?? [])]) if (name.includes('$')) refuseDollar(name);
  for (const block of Object.values(file.services)) refuseDollars(block, undefined);
  const services = Object.fromEntries(Object.entries(file.services).map(([name, svc]) => [name, inKeyOrder(svc)]));
  const volumes = file.volumes?.length ? { volumes: Object.fromEntries(file.volumes.map((name) => [name, {}])) } : {};
  // YAML 1.1 quotes what a 1.1 reader takes as another type, as `no`; the core octal tag quotes what a 1.2 reader does, as `0o17`
  const document = new Document({ services, ...volumes }, { version: '1.1', customTags: ['intOct'], aliasDuplicateObjects: false });
  visit(document, {
    Pair(_, pair) {
      if (isScalar(pair.key) && flowKeys.has(String(pair.key.value)) && isSeq(pair.value)) pair.value.flow = true;
    },
  });
  // A line width of 0 folds no long value
  return `${generatedHeader(printedBy)}\n\n${document.toString({ lineWidth: 0, flowCollectionPadding: false, singleQuote: true })}`;
}

/** The task `compose`: prints the Compose file the deploy renders from the description, which each machine's user data carries. */
export function main(): void {
  process.stdout.write(renderCompose(machineComposeFile));
}
