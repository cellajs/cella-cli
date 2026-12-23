<!-- review:unreviewed -->
# host

A second placement of a release: every role of an environment on one long-lived Docker host, as one Compose project, with a Postgres container and a Caddy ingress beside the app. It is for an environment a team runs on a machine of its own, such as a staging server at home.

The release it runs is the one a deploy to Scaleway runs: the same Compose services, the same static env and the same env files, from the same description.

The placement is the command. `cella infra host <verb>` runs this folder, and no step of the Scaleway deploy asks which placement it serves.

## What the host replaces

| On Scaleway                              | On the host                                                     |
| ---------------------------------------- | --------------------------------------------------------------- |
| A machine per role, made for one release | The role's containers in one Compose project, replaced in place |
| The load balancer and its certificate    | A Caddy container, which gets the certificate itself            |
| The load balancer's private frontend     | The Compose network: a role reaches another by its service name |
| Managed Postgres                         | A Postgres container with its own certificate                   |
| Secret Manager                           | A values file in the host's state folder                        |
| The main job on a schedule               | A timer on the host that runs `host tick`                       |
| The builder machine                      | The host's own Docker                                           |
| The agent                                | Compose's health checks                                         |

The buckets stay where they are: the app's files and the built frontend live in Object Storage, and the frontend proxy reads them there.

Inside the project the app's public host names are the ingress. A container that calls the app's own address, as the API's health probe of another service does, stays on the host.

Both forms run. Under `singleVM` the host process carries the co-hosted services, and in split form each service is a container of its own. The app's mode config decides, as it does on Scaleway.

## Commands

| Command                        | What it does                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| `host deploy --mode <mode>`    | Deploys the commit the checkout is on.                                              |
| `host tick --mode <mode>`      | Looks for the environment's target and deploys it when no run has. A timer runs it. |
| `host compose --mode <mode>`   | Prints the host's Compose file.                                                     |
| `host caddyfile --mode <mode>` | Prints the ingress configuration.                                                   |

## A deploy

A deploy runs on the host, from a checkout of the app at the commit it deploys. The checkout holds that commit alone: the deploy rejects a changed or an untracked file.

1. It reads the values file and generates each value the engine makes: the random secrets, the values derived from them and the database passwords. What it generated it appends to the file, once.
2. It writes the Compose file, each role's static env and the ingress configuration into the state folder.
3. It starts the database, makes its certificate on the first run, and creates the engine's three roles, the app's logins and the database when they are absent.
4. It composes each role's env file. A required value the operator has not written ends the run blocked, before anything is built.
5. It builds the images and the frontend with the host's Docker, then uploads the frontend's hashed files.
6. It starts the roles one after another, the primary first: its release companion migrates the database before another role starts the release.
7. It starts the ingress anew, publishes the frontend's entry files and runs the smoke checks against the public address.

Each run leaves a record in the state folder, written after every step. The timer never deploys a target a record names under its retry counter: a failed target waits for the next commit, or for a raised counter in `cella/infra/environments`.

## The timer

`host tick` is one look. It reads `cella/infra/environments` at the head of the default branch, as a scheduled run on Scaleway does, and finds the environment's target. A target with a run record under its retry counter is done, however that run ended.

For a new target the look makes a git worktree at that commit in the state folder, installs that commit's engine there and runs its `host deploy`. A release deploys by its own engine and description, from a tree that holds the commit alone. The checkout the timer runs from stays as it is.

Where an environment deploys releases only, as production does, the look applies the rule of a Scaleway deploy: a release tag names the commit, and the default branch contains it.

The look reads git with the machine's own access to `origin`, and starts nothing while a deploy runs. The timer must not start a look while one runs, and a systemd `oneshot` service does not.

A run's record is the deploy's own, opened once it holds the host. What fails before that leaves no record, and the next look tries again: a remote that does not respond, an install that fails. Two ends the look records itself, as failed: a target the release rule rejects, and a deploy that ends before its record.

## The state folder

`~/.config/<slug>/host` holds what the host keeps between deploys: the values file, the rendered files, the run records, the lock and the timer's worktree. The slug is the mode's. Docker volumes hold the database, its certificate and the ingress's certificates.

The values file is the one file an operator writes. It takes a `NAME=value` line per runtime value the description lists for the operator, the uploads key the app signs with, and each app bucket's path and keys. A value is the rest of its line as written, without quotes. The engine appends to it and never rewrites a line.

The file is the host's only copy of the keys the engine made. A key whose line is removed is made anew, and what the old one protected can no longer be read: keep a copy of the file.

An operator reads the project from the folder with `docker compose ps` and `docker compose logs`. Starting a service is the deploy's work: a role's static env names the images its services run, and Compose reads it only when the deploy passes it.

## What it leaves out

- **No overlap.** A container is replaced in place: a deploy interrupts each service for the time its replacement takes to start.
- **No way back.** A deploy that fails after the first role started leaves the host as far as it got. The record says so, and the next target deploys over it.
- **No backups.** The database lives in a Docker volume, and nothing copies it.
- **No apex redirect.** The ingress serves the app's host names alone.
- **One environment per host.** The ingress takes ports 80 and 443.

## When it fails

| What you see                                   | Cause                                                                           | What fixes it                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `Blocked: required runtime values are not set` | The values file lacks a required value                                          | Write it into the values file, then run `host deploy`      |
| `another deploy of this host runs as pid <n>`  | A deploy runs, or another process took the id of one that died                  | Wait for it, or remove the lock file when no deploy runs   |
| The ingress serves no certificate              | The host name does not resolve to the host, or ports 80 and 443 do not reach it | Caddy retries on its own once they do                      |
| The smoke checks fail on a first deploy        | The public address does not reach the host yet                                  | Fix the address, then raise the retry counter              |
| The smoke checks fail, the app serves outside  | The router does not send its own public address back in                         | Name the app's hosts in `/etc/hosts` as `127.0.0.1`        |
| `the upload to <bucket> ... failed: Forbidden` | The uploads key may not write the frontend bucket, or the bucket is absent      | Fix the key or the bucket, then run `host deploy`          |
| The tree differs from the commit               | A changed or an untracked file in the checkout                                  | `hostDeploy` rejects: the images would not be the commit's |
| A record stays `running`                       | The deploy died, as at a reboot                                                 | Raise the retry counter                                    |
| The timer's deploy failed or blocked           | The record and the log name the step                                            | Fix it, then run `host deploy` in the folder's `checkout`  |
