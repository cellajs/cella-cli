// review status:unreviewed

import { appServices, processIdentityEnv } from '../lib/description';
import { assembleCompose } from './infrastructure';
import { machineCompose } from './machine';
import type { ServiceMeta } from './types';

/** The app's services as Compose runs them, wherever they are placed. */
export const appComposeFile = assembleCompose(appServices, { processIdentityEnv });

/** The Compose file a machine on Scaleway runs, which the task `compose` prints. */
export const machineComposeFile = machineCompose(appComposeFile, appServices);

/** A service's slug: a key of the description's `services`. */
export type ServiceName = string;

/** Ordered logical-service metadata, derived from the app's Compose model. */
export const services: readonly ServiceMeta[] = Object.values(appComposeFile.services)
  .map((svc) => svc['x-service'])
  .filter((meta): meta is ServiceMeta => meta !== undefined);
