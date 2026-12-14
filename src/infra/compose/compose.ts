// review status:unreviewed

import { appServices, processIdentityEnv } from '../lib/description';
import { assembleCompose } from './infrastructure';
import { machineCompose } from './machine';

/** The app's services as Compose runs them, wherever they are placed. */
export const appComposeFile = assembleCompose(appServices, processIdentityEnv);

/** The Compose file a machine on Scaleway runs, which the task `compose` prints. */
export const machineComposeFile = machineCompose(appComposeFile, appServices);
