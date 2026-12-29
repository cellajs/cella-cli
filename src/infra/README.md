<!-- review:unreviewed -->
# Deploy engine

The engine behind `pnpm cella infra`: it installs a cella app on [Scaleway](https://www.scaleway.com/) with [Pulumi](https://www.pulumi.com/docs/) and deploys its releases.

What an operator does with it, how a release flows, the status checks and the vocabulary are in the template's [Infra CLI guide](https://github.com/cellajs/cella/blob/main/cella/infra/README.md), which the docs site shows.

## How an app runs it

- **The app's part** is its `cella/infra/` folder, a plain folder with no package of its own: the [description](#the-description), the Pulumi project, the stack files and the environment records. The app root is the working directory, or two folders up when that is `cella/infra`, where Pulumi runs the program. A root without `cella/infra/description.yml` is rejected. Pulumi, the Scaleway provider and the S3 SDK are peers, which the app's `cella/package.json` pins with the engine: the app's `cella` folder is a workspace package, and Pulumi in `cella/infra` resolves them there.
- **Commands**: `pnpm cella infra` opens the infra CLI. A first word that names a task, such as `main-job` or `description-hash`, runs that task. CI starts one with `pnpm cella infra <task>`; the engine image, the builder and the engine itself start one by the bin of the engine the `cella` package installs, `cella/node_modules/.bin/cella infra <task>`, from the app root. Two tasks are for a person to read. `pnpm cella infra compose` prints the Compose file a deploy renders. `pnpm cella infra description --mode <production|staging>` prints the app as the engine of that environment sees it, indented: the text the applied description's hash is taken of, which `description-hash --json` prints on one line.
- **Exports**: `@cellajs/cli/infra/program` is the Pulumi program an app's `program.mjs` hands over to. `@cellajs/cli/infra/contract` holds what an app's own tests check its files against, the tasks a person runs among it. `dist/infra-description.schema.json` is the description's JSON Schema, which the file's first line names, and `dist/infra-description-app.schema.json` the one of the app's own file.
- **Build files**: the package ships the engine image's Dockerfile and the agent's and the frontend proxy's build folders under `dist/infra-assets`, the agent bundled. The builder stages them before it bakes.

## The description

`cella/infra/description.yml` states what only a deployment knows: the services, the runtime secrets with the services or images that read them, the database, the managed keys, the general settings and the env keys that select which service a container runs. The schema is strict. An unknown key, a wrong type or a broken rule stops the load, and the message names the key's path.

An app keeps its own deployment lines in `cella/infra/description.app.yml`: a service or a secret of its own, its services in the template's lists, a value it sets otherwise. The template ships none, and an upgrade keeps it as written. Without one, the engine reads `description.yml` alone.

The engine merges the app's file into `description.yml` before the file stage. Two maps merge key by key, the template's keys first. Two lists join: the template's members, then each of the app's it lacks. Any other value of the app's replaces the template's. A per-mode value is replaced whole: the app's file states every mode. The stages check the merged description, and the applied description's hash is taken of it.

The load rejects a `null`, a prototype key or a list member that is no plain value in the app's file, and any other `description*.y*ml` in the folder. An entry of `services`, `runtimeSecrets`, `managedKeys` or `buckets` that `description.yml` declares takes only the fields it changes in the app's file: a complete entry there is rejected as a second declaration. A rejection of a line the app's file wrote names that file.

`pnpm cella infra description` lists each replaced value with both values on stderr. A plan counts them on one line before it starts. The list stays out of the hash.

The engine reads the description in two stages. One process serves one mode, and the app's `appConfig` is built once, when a module of its `shared` first loads. The file stage serves the CLI's menus and the engine modules that read the services and secrets before the mode is known: it imports nothing of the app.

The app stage loads once the mode is set, imports `appConfig` and rejects a port the file states otherwise. A routed service's path is stated in `appConfig` alone: the app stage reads it from the service's URL.

A **reference** names an export of an app file as `'<path from the app root>#<export>'`, the path under `shared/` or `cella/infra/`: the engine image holds those two folders alone. A derived secret's `with` names the function that turns its source's value into its own, and the proxy service's `headers` names its CSP, embed CSP and Permissions-Policy. The app stage rejects a missing file or export and a value of the wrong kind.

A service's `dockerfile` is `engine:proxy`, the engine's frontend proxy, or a path inside the app with no leading `/` and no `..` segment. An `env` value is literal or holds `@{<service>.<property>}` for a value the engine fills. It takes no `$`, which Compose would interpolate, and no `#` after whitespace, where a machine's env file ends it. The load rejects a slug, an env key or a managed key's suffix the engine uses itself, naming what uses it.

A generated secret states its `secretName`, the container that keeps its value: another name would make a new container with a new value. The applied description holds what each derivation returns for a fixed probe input: a change to the function, or to what it calls, owes an apply. A derivation is a pure function of any string. One that throws on the probe stops every task, and one that returns another value on each call owes an apply every time.

### Rotating a generated secret

`rotatable` states what a rotation does with a generated secret. With `true`, `rotate-secrets` writes a fresh value. Left out, no rotation replaces it, as for a pepper of stored hashes.

With `list`, the value is a comma-separated list of keys: the app encrypts with the first and decrypts with any. The app re-encrypts its stored values under the first one. `rotate-data-keys` then replaces the key in three runs, each of which ends with a deploy:

1. **`add`** puts a new key in the second place. Every machine can then decrypt with it.
2. **`promote`** moves it to the first place, where it encrypts.
3. **`drop`** takes the older key out, once the app says that every stored value is under the first.

Each run follows from the step the last one recorded, and the stored list must hold as many keys as that step left. `promote` and `drop` also wait until every machine was booted after the last rotation. A run that finds otherwise changes nothing. The version of the secret from before a run stays in Secret Manager, disabled.

### Database logins

A store's `logins` declares the app's own logins on its database, each under its SQL role name: a `level`, the `variable` its connection string fills and the `services` that read it. The connection string is a runtime secret whose stored name is the variable in kebab-case. The apply makes each login after the engine's three roles and keeps its password in the engine folder, as for `runtime_role`. A rotation gives it a fresh one.

The `level` is the provider's: `readonly`, `readwrite`, or `all`, which also creates schemas and tables. A managed database rejects a grant of `CONNECT`, so a login connects through its level. The apply sets it once, when the login holds no privilege on the database, and it covers the tables that exist then.

Those table rights hold from the apply until the app's next release takes them back. The app's own migrations revoke what the login must not hold, such as the table rights and `TEMPORARY`, and grant it its own, as the template's do for `runtime_role`. The engine does no more.

On a host, the deploy makes each login with `CONNECT` on the database, and `CREATE` at level `all`. Its password is the values file's `HOST_DB_LOGIN_<NAME>_PASSWORD`.

The load rejects a name an engine role or PostgreSQL keeps, a service the description lacks, and a variable another secret holds. A variable `runtimeSecrets` also declares is rejected: the login's connection string is its value.

### App buckets

`buckets` declares the app's private buckets, each under an id. The apply makes the bucket `<slug>-<id>` with a policy that denies every principal it does not name. A teardown keeps it with its files.

Each entry of `access` is an application of its own: its `rights` (`read`, `write`, `delete`), the `services` that read its key, and the two `variables` the key's halves fill. `iam` makes the application, its policy and its key, and writes the halves into the runtime folder, as it does the uploads key. `rotate-keys` makes them anew.

- **The bucket policy limits a key to its bucket.** A right is an object permission set on the whole project. It reaches every bucket of the project that has no policy of its own.
- **Ten statements at most.** A bucket policy holds the operators' statement and one per access. A bucket takes nine accesses at most.
- **A `read` access lists and reads.** It gets no write or delete set and no write or delete action.
- **`versioned`** keeps each object's earlier versions as long as the database's backups. It defaults to false: a bucket of irreplaceable files opts in.
- **`path`** names the variable that holds the bucket as `s3://<name>/`, which the apply writes.

The apply adopts a bucket that already lives in the project under its declared name. Its `up` then replaces that bucket's policy, so a key made by hand loses its access. It sets versioning only when `versioned` is true, and enabling it cannot be undone. A name another account holds stops the `up`, which names the bucket.

The load rejects an id or access name that makes no valid bucket, application or policy name, an id of the engine's own buckets, a tenth access, a service the description lacks, and a variable another secret holds. A variable `runtimeSecrets` also declares is rejected: the engine fills it. A managed key's suffix that starts with `bucket-` is rejected too.

### In an editor

An editor validates the file against the JSON Schema with a first line such as `# yaml-language-server: $schema=../node_modules/@cellajs/cli/dist/infra-description.schema.json`. The schema holds the structure, the key patterns and the enums. The app's file takes `infra-description-app.schema.json` in that line: the same schema with no field required.

The load alone checks the rules across fields and entries: the proxy's `headers`, which of `generation`, `rotatable`, `required`, `derivedFrom` and `secret` go together, a generated secret's `secretName`, the services, images and secrets an entry names, a login's name and variable, a bucket's names and accesses, unique ids and stored names, reserved names, and the comparison with `appConfig`. A file the editor accepts can still fail the load: the engine has the last word.

## File map

| Path                                                 | Holds                                                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [command.ts](command.ts), [run.ts](run.ts)           | The `infra` command, and the hand-over to a task or the infra CLI                                       |
| [contract.ts](contract.ts), [program.ts](program.ts) | The package's two infra code exports                                                                    |
| [cli/](cli/)                                         | The menu and its actions                                                                                |
| [resources/](resources/)                             | The Pulumi program: the foundation, no machine                                                          |
| [tasks/](tasks/README.md)                            | The deploy's steps and the operator tasks                                                               |
| [lib/description/](lib/description/)                 | The description's schema and its two stages                                                             |
| [lib/](lib/)                                         | What they share                                                                                         |
| [compose/](compose/)                                 | The Compose model, rendered in memory from the description's services                                   |
| [agent/](agent/)                                     | The agent every machine runs                                                                            |
| [caddy/](caddy/)                                     | The frontend's Caddy image and its Caddyfile                                                            |
| [Dockerfile](Dockerfile)                             | The engine image an apply builds                                                                        |
| [tests/](tests/README.md)                            | Tests that span modules, their helpers, and the fixture app: a description and a production `appConfig` |

Its history before the move is in the template's: `git log -- infra/` in [cella](https://github.com/cellajs/cella).
