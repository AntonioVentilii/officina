# Deployment

Infrastructure for the Vici instance of Officina. Identifiers here are not secrets; secret values never go in this repository.

## Resources

| Resource            | Identifier                                                                                     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fly.io app          | `vici-officina` (org `vici`), deployed                                                         | `https://vici-officina.fly.dev`, live. Exactly one machine (`fly scale count 1`): the scheduler runs inside it, and Fly's default high-availability pair would mean two schedulers. IPv4 (shared) and IPv6 allocated by hand after the first deploy failed to. The name `officina` is taken on Fly.                                                                                                                                                                                                                                                                                                                                                        |
| Postgres            | `officina-pg` (org `vici`, ams, shared-cpu-1x, 1 GB)                                           | Unmanaged Fly Postgres, attached to the app as `DATABASE_URL`. Managed Postgres was tried first and destroyed: its cheapest plan is $38 a month.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| GitHub App          | **Officina Workshop**, slug `officina-workshop`, App ID `4965437`, owned by `@AntonioVentilii` | The name "Officina" is reserved on GitHub. Installable on any account. Permissions: contents, issues, pull requests read/write; checks, commit statuses and metadata read-only; no Actions, Workflows or Administration. Callback `https://vici-officina.fly.dev/auth/github/callback` (strict matching). Installed on `ViciApp/vici-app` and `ViciApp/vici-dataroom` (installation `165108978`), and on `AntonioVentilii/officina` (installation `183979113`). Webhook active. Subscribed events: check_suite, issue_comment, issues, pull_request, pull_request_review, push (push only since 2026-11-14; see Projects), status. Nothing reads `issues`. |
| Anthropic workspace | **Officina** (`ANTHROPIC_WORKSPACE_ID` in `fly.toml`), geo US                                  | Agents synced; per-project environment `env_01BLpDE9hPGeGhGTRfntdrQX`. No API key anywhere (federation). Monthly spend limit set; the amount is kept only in the Console.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

## Secrets

Stage them without deploying: `fly secrets set --app vici-officina --stage NAME=value`.

| Secret                     | Status     | Where it comes from                                                                                                                                                                                                                                   |
| -------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_APP_ID`            | set        | The App ID above                                                                                                                                                                                                                                      |
| `GITHUB_APP_PRIVATE_KEY`   | set        | Generated on the GitHub App settings page and piped from the downloaded file without being read; the file was moved to the Trash.                                                                                                                     |
| `GITHUB_APP_CLIENT_SECRET` | set        | Generated on the GitHub App settings page and copied into Fly from the clipboard without being read. With `OFFICINA_TOKEN_KEY` it turns on GitHub sign-in and approving and merging as the verifier. The client ID is public and lives in `fly.toml`. |
| `OFFICINA_TOKEN_KEY`       | set        | `openssl rand -base64 32`, piped straight into Fly. Encrypts members' GitHub tokens at rest; rotating it only means members connect GitHub again.                                                                                                     |
| `GITHUB_WEBHOOK_SECRET`    | set        | Generate with `openssl rand -hex 32`, stage it, and set the same value on the GitHub App webhook.                                                                                                                                                     |
| `ANTHROPIC_API_KEY`        | not needed | Production authenticates by workload identity federation (below). An API key is only for local development on a non-Fly host.                                                                                                                         |
| `ANTHROPIC_MODEL`          | not needed | Unset, the Opus tier runs the newest Opus the Models API lists. Set it only to hold that tier on a specific model id.                                                                                                                                 |
| `ANTHROPIC_SONNET_MODEL`   | not needed | The same for the Sonnet tier.                                                                                                                                                                                                                         |
| `ANTHROPIC_HAIKU_MODEL`    | not needed | The same for the Haiku tier.                                                                                                                                                                                                                          |
| `DATABASE_URL`             | set        | Set by `fly postgres attach`.                                                                                                                                                                                                                         |

Without the GitHub App credentials or any Anthropic credentials the API still runs and logs `engine disabled` with the missing names.

## Anthropic credentials: workload identity federation

No Anthropic API key exists in production. The machine mints a short-lived OIDC token from Fly's agent socket (issuer `https://oidc.fly.io/vici`, subject `vici:vici-officina:<machine>`, audience `https://api.anthropic.com`), and the federation rule exchanges it for a short-lived access token scoped to the Officina workspace. Each identity token is single-use, so a fresh one is minted per exchange.

These identifiers are public and live in `fly.toml` under `[env]`, the only place their values are written:

| Setting                        | What it names                              |
| ------------------------------ | ------------------------------------------ |
| `ANTHROPIC_FEDERATION_RULE_ID` | The rule `officina-fly`, issuer `fly-vici` |
| `ANTHROPIC_ORGANIZATION_ID`    | The Anthropic organization                 |
| `ANTHROPIC_SERVICE_ACCOUNT_ID` | The service account `officina-engine`      |
| `ANTHROPIC_WORKSPACE_ID`       | The workspace Officina                     |

The rule only accepts tokens whose subject starts with `vici:vici-officina:` and whose `app_name` claim is `vici-officina`, so only that Fly app can assume this identity. The boot log line `anthropic credentials` reports which mode is in use.

## Runtime

The API is built from the root `Dockerfile` (which includes `agents/`) and configured by `fly.toml` (region `ams`, health check on `/health`, one machine always on because the scheduler runs inside it). On boot it validates its environment, applies pending migrations and starts listening; then the engine fails runs orphaned by a previous process and interrupts their sessions, resolves the model of each tier (log line `model in use`, once per tier) and syncs each role agent to its own (`agents synced`), then starts the scheduler every `SCHEDULER_INTERVAL_MS` (default 15 seconds). While passes keep failing (log line `pass failed`, with `failedInARow`), the wait doubles after each one, up to five minutes (or the interval itself, when that is longer), and the first pass that succeeds brings it back to the interval. When GitHub refuses a call for a rate limit (a 403 or 429 with `retry-after`, or with `x-ratelimit-remaining: 0` and `x-ratelimit-reset`), the App client remembers when it resets and the next pass waits until then, at most an hour (log line `next pass held`, with `until`), instead of calling GitHub again every interval. Run exactly one machine: orphaned-run recovery assumes a single scheduler.

The Claude connector needs nothing more: it lives at `OFFICINA_PUBLIC_URL` + `/mcp` (here `https://vici-officina.fly.dev/mcp`), which must be https (the API refuses to start with an http address other than localhost), and uses the same database. Its tables come with the migrations.

## Releases and deploys

Merges to `main` do not deploy. `.github/workflows/release-please.yml` keeps a standing release PR, titled `chore(release): vX.Y.Z`, with the version bump and `CHANGELOG.md` built from the merged PR titles. Merging it cuts the `vX.Y.Z` tag, and `.github/workflows/deploy.yml` ships that tag to `vici-officina` with `flyctl deploy --remote-only --ha=false`. Merge the release PR when a restart is acceptable: runs in flight are stopped as the process shuts down, or on boot if it could not, and their steps run again.

| Setting                   | Where                                  | Value                                                                                                                      |
| ------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `RELEASE_BOT_APP_ID`      | repository variable                    | `4365677`, the av-automation GitHub App, which must be installed on this repository                                        |
| `RELEASE_BOT_PRIVATE_KEY` | repository secret                      | the av-automation app's private key, the same one sfrido and scaven-family use                                             |
| `FLY_API_TOKEN`           | secret on the `production` environment | `fly tokens create deploy -a vici-officina`, piped into `gh secret set FLY_API_TOKEN --env production` without being read  |
| `production` environment  | repository settings                    | deployments limited to `v*` tags, so only a released version can read `FLY_API_TOKEN`                                      |
| `release-tags` ruleset    | repository rules                       | only admins and the av-automation app may create, move or delete a `v*` tag, so the App's build token cannot cut a release |

A manual `fly deploy` still works for an emergency fix; the next release supersedes it.

## Projects

All in workspace `vici`, owned by the instance owner. Officina is a project of itself: requests about Officina go through Officina, with its config in `.github/officina.yml`. When Officina itself is broken, the fix lands as a direct pull request.

| Repository                 | Project id                             |
| -------------------------- | -------------------------------------- |
| `ViciApp/vici-app`         | `010b5462-fb9f-4c75-8b71-39643a8b1e7a` |
| `ViciApp/vici-dataroom`    | `51a5f429-8c43-4d48-97d2-fef64c1bbf62` |
| `AntonioVentilii/officina` | `64b12917-e272-4cd9-b9af-a53284689617` |

A push to a project's default branch that changes `.github/officina.yml` refreshes its stored config when the new file is valid; a missing or invalid file is reported and the last valid config stays in force. It needs the App subscribed to `push`. Until 2026-11-14 it was not, no push ever arrived, and both configs went stale. To check that pushes arrive, count them on the server: `select count(*), max(received_at) from webhook_deliveries where event = 'push'`. To reload a config by hand, run `add-project` for the repository again (step 5 below, without `--config-file`): it rereads the config from the default branch and keeps every member's role. It also applies the onboarding gate (`docs/architecture.md` section 5), so check first that every page the config requires is on the default branch, or the project's builds wait for an onboarding task.

## First deploy (done 2026-09-26)

Kept as the runbook for a second instance.

1. Create and attach Postgres to `vici-officina`.
2. Put the instance's own app name and `[env]` values in `fly.toml`: ours point the links, the GitHub callback and the federation at `vici-officina`. Stage every other secret the table above marks as set, then `fly deploy --ha=false` (one machine: two would run two schedulers, and each boot would fail the other's runs); confirm `https://vici-officina.fly.dev/health`, a log line `api listening` with `engine: true`, and `anthropic credentials` with `mode: federation`.
3. Sync the agents: `fly ssh console --app vici-officina -C "bun apps/api/src/cli.ts setup-agents"`. Since agents sync on every boot this is now only a manual override.
4. Install the GitHub App on the projects' repositories only (selected repositories): today `ViciApp/vici-app`, `ViciApp/vici-dataroom` and `AntonioVentilii/officina`.
5. Register each of those repositories, one command per repository (here `ViciApp/vici-app`): `fly ssh console --app vici-officina -C "bun apps/api/src/cli.ts add-project --workspace vici --repo ViciApp/vici-app --owner-email <email> --owner-name Antonio"`. Until a repository has `.github/officina.yml` on its default branch, pass it with `--config-file`: the command runs on the server, so the path is one there.
6. Activate the GitHub App webhook at `<public URL>/github/webhook`, with the same `GITHUB_WEBHOOK_SECRET`.
7. Set a monthly spend limit on the Officina Anthropic workspace.
8. Check the federation rule's authentication log in the Console for a successful exchange.

## Still open

- Drop the machine-local copy of vici-app's config: `.github/officina.yml` and `docs/ai/officina.md` are on its default branch.
