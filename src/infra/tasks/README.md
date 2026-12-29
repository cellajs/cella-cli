<!-- review:unreviewed -->
# tasks

The deploy's steps and the operator tasks. `deploy-run` loads one run config (the app's config, its names and the deploy key) and calls each step with it, and its tests replace the step modules with `vi.mock`.

The sequencers below it take their live effects as arguments: `geoip-refresh` as functions on its plan, `reset-database` as the RDB client, `build-release`, `switch-machines`, `clear-machine-links` and `main-job` as an effects object beside it. Unit tests pass fakes that prove the deploy's guarantees: the lease, a re-run that changes nothing, the run record and its exit codes, and each rejection.

- **Deploy steps**: [main-job.ts](./main-job.ts) finds a scheduled run's target and ends the run when that target has a record, checks a releases-only target against the release tags and runs the deploy in its own process, and [deploy-run.ts](./deploy-run.ts) runs the steps in order on the table `deploy-env.ts` builds: the lease, the live record, the engine check, `compose-env` (each role's env file, composed in memory), `build-release`, the description check, the env files written, `geoip-refresh`, the switches, `clear-machine-links` and `smoke`.
- **Build**: `build-release` makes the builder machine, with the image bake into archives and the frontend's build env from [lib/builder](../lib/builder), then uploads the frontend files from their archive with `frontend-assets`, whose prune after the publish deletes the hashed files no release that served within the retention lists. `print-builder-script` prints the builder's frontend script for a run outside a deploy, as CI's frontend build does.
- **Switch**: `switch-machines` switches each role to its new machine, the primary first, and reads the pools until an address serves or drained.
- **Apply and operator tasks**: `ensure-state-bucket` (the install's state bucket), `publish-engine` (the engine image and `applied.json`), `description-hash` (what the apply records and a builder reports) and `description` (the description it hashes, for a person), `ensure-database`, `ensure-secrets`, `rotate-key-list` (one step of replacing a key that encrypts stored data), `seed-operator-secrets`, `repair-certs`, `reset-database` and `final-dump` (the database into the boot-diag bucket before a teardown).
- **IAM tasks**, written at an Owner moment: `declared-policies`, `application-keys` (the uploads key and the bucket keys), `setup-ci-key`, `setup-operators`, `setup-observer-app`, `provision-managed-key`, `transloadit-key`; `application-plan` reads where the IAM applications differ from the declared ones.
- **Pull request checks**: `privileged-check` renders the base and the head with `privileged-footprint`; `release-applied-check`, on the release PR, holds the head's `description-hash` against the one the last apply published.

## Failing a task

A task that [deploy-run.ts](./deploy-run.ts) runs in-process reports failure by throwing, never through `process.exit` or `process.exitCode`: the deploy stops only on a throw. A task whose exit code means something to a standalone caller (exit 2, blocked: the env composition for a missing required secret) throws `ExitCodeError` ([lib/utils/errors.ts](../lib/utils/errors.ts)): `runTask` ([run.ts](../run.ts)) exits with its code, and [main-job.ts](./main-job.ts) ends a deploy that threw it blocked.
