// review status:unreviewed

import { machineEnvEntries, requiredWithoutValue } from '../../deploy/machine-env';
import { byMaker } from '../../runtime-secrets';
import { createSecretManagerClient } from '../../scaleway/scaleway-secret-manager';
import { runtimeFolder } from '../../scaleway/secret-paths';
import { check, probed, valuesAction } from '../check';
import type { StatusProvider } from '../types';

/** The env vars of the required runtime values with no version: a deploy would end blocked composing an env file that needs one. */
export type SecretsFacts = string[];

/** Every value a machine's env file needs, read from the runtime folder's metadata as the deploy's compose step checks it. */
export const secretsProvider: StatusProvider<SecretsFacts> = {
  domain: 'secrets',
  async gather(session) {
    if (!session.scalewayKeyAvailable || !session.secretKey || !session.projectId) return undefined;
    try {
      const { appConfig, secretKey, projectId } = session;
      const client = createSecretManagerClient({ secretKey, region: appConfig.s3.region, projectId });
      return requiredWithoutValue(machineEnvEntries(appConfig), await client.listSecretsUnder(runtimeFolder)).map((entry) => entry.envVar);
    } catch {
      return undefined;
    }
  },
  evaluate(facts, session) {
    const secrets = check('secrets.required', 'Env vars', 'scaleway');
    return [
      probed(secrets, session.scalewayKeyAvailable, facts, 'could not read Secret Manager', (missing) => {
        if (missing.length === 0) return secrets.ok('every required value is set');
        const groups = byMaker(missing);
        // One action at a time: once it stored its values, the next read names the next one.
        const verdict = secrets.missing(`required values not set: ${missing.join(', ')}`, groups[0] && valuesAction(groups[0].maker));
        if (missing.length === 1) return verdict;
        const items = groups.flatMap(({ maker, envVars }) => envVars.map((envVar) => [envVar, maker]));
        return { ...verdict, headline: `${missing.length} required values not set`, items };
      }),
    ];
  },
};
