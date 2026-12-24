// review:unreviewed

/**
 * What an app's own tests read of the engine to check its files against it: the proxy's build folder, the services and runtime secrets
 * its description resolves to, the operator actions and the tasks a person runs, which its docs name, and the Node it deploys.
 */

export { documentedTasks } from './cli/help';
export { pinnedNodeVersion } from './lib/deploy/node-image';
export { appServices } from './lib/description';
export { isOperatorActionId, menuRows, operatorActions } from './lib/operator-actions';
export { runtimeSecretConsumers, runtimeSecrets, runtimeSecretsForConsumer } from './lib/runtime-secrets';
export { engineAssetsDir } from './lib/utils/paths';
