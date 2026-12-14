// review status:unreviewed

import { getFlag } from '../../lib/utils/args';
import { errorMessage } from '../../lib/utils/errors';
import { runAgent } from './agent';

// `infra-agent agent --plan <path>`: the agent runs as long as the machine runs, as its health ports keep the process alive after a drain.
const [command, ...words] = process.argv.slice(2);
const planPath = getFlag(words, '--plan');
if (command !== 'agent' || !planPath) {
  console.error('Usage: infra-agent agent --plan <path>');
  process.exit(1);
}
runAgent(planPath).catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exit(1);
});
