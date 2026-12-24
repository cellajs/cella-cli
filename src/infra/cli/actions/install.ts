// review:unreviewed

import { loadStackContext } from '../../lib/stack/stack-context';
import type { InfraContext } from '../shared';
import { printLaunchChecklist } from './install-checklist';
import { runOperatorPart } from './install-operator-part';
import { runOwnerMoment } from './install-owner-moment';
import { acquireOperatorKey } from './operator-key';

/**
 * Install or resume a stack. A run that makes IAM applications (a first install, an install that never created its CI key) starts with an Owner
 * moment: the project and the IAM applications, written with an Owner API key typed at the prompt. Everything else (state, stack, passphrase, the
 * first `pulumi up`, secret values) runs on a one-day operator key, which writes no IAM. A resume that only re-syncs needs no Owner key.
 * The stack file is read again first: a retry runs on the context loaded before the first try, whose install marker and project it lacks.
 */
export async function runInstall(loaded: InfraContext): Promise<void> {
  const context = await loadStackContext(loaded.environment);
  await printLaunchChecklist(context);
  const moment =
    context.state === 'bootstrapped'
      ? undefined
      : await runOwnerMoment(context, { does: 'creates the project and the deploy keys', createOperatorKey: true });
  const operatorKey = await acquireOperatorKey(context);
  await runOperatorPart(context, operatorKey, moment);
}
