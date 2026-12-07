# Likestop Cloudflare environment configuration and lifecycle

Status: prototype tooling · Free plan · Companion to `SERVER-DESIGN.md`

## 1. What this adds

This document defines the configuration and scripts that create, run, pause, and reset the Cloudflare prototype:

- a Cloudflare Worker that holds provider keys and serves `/v1/*`;
- a Cloudflare Pages project that hosts the static page;
- a KV namespace for static topology snapshots;
- one settings file that describes the names, paths, origins, and maintenance page;
- `setup`, `start`, `stop`, and `reset` commands.

The scripts do not replace the Worker implementation. `SERVER-DESIGN.md` describes the Worker contract and the provider allowlist. The scripts deploy whatever exists at `worker.entry` and inject the generated bindings.

## 2. Files

| Path | Purpose |
|------|---------|
| `cloudflare/config.json` | Committed settings: Worker name/entry, Pages project, KV title, origins, maintenance text |
| `cloudflare/config.local.json` | Optional ignored overrides for account-specific values |
| `cloudflare/.dev.vars` | Ignored local secrets, uploaded to the Worker during `start` |
| `cloudflare/.dev.vars.example` | Template for the required secret names |
| `cloudflare/package.json` | Pins Wrangler and exposes the lifecycle commands |
| `cloudflare/.state/` | Ignored generated state: KV namespace id, deployed URLs, phase |
| `server/wrangler.toml` | Generated Worker config; ignored |
| `server/src/index.js` | Worker implementation, provided separately from `SERVER-DESIGN.md` |
| `scripts/cloudflare/lib.mjs` | Shared configuration, Wrangler, state, Pages, and KV helpers |
| `scripts/cloudflare/setup.mjs` | Create the Cloudflare resources without deploying |
| `scripts/cloudflare/start.mjs` | Deploy the Worker and Pages site |
| `scripts/cloudflare/stop.mjs` | Switch the Worker and Pages site to maintenance mode |
| `scripts/cloudflare/reset.mjs` | Delete resources and optionally rebuild a clean environment |

## 3. Settings file

`cloudflare/config.json` is the committed source of truth for everything that is not a secret or an account identifier.

```json
{
  "project": "likestop-prototype",
  "accountId": "",
  "worker": {
    "name": "api",
    "entry": "server/src/index.js",
    "compatibilityDate": "2026-11-01",
    "workersDev": true,
    "workersDevSubdomain": "likestop",
    "publicUrl": "https://api.likestop.workers.dev",
    "serviceEnabledVar": "SERVICE_ENABLED",
    "kvBinding": "TOPOLOGY"
  },
  "pages": {
    "project": "likestop-prototype",
    "branch": "main",
    "customDomain": "likeabus.app",
    "include": ["likestop.html", "js", "css", "img", "webfonts", "favicon.ico"],
    "indexFrom": "likestop.html"
  },
  "api": {
    "version": "v1",
    "allowedOrigins": ["https://tishtosh.github.io", "https://likeabus.app", "https://www.likeabus.app", "http://localhost:8000"]
  },
  "topology": {
    "kvNamespaceTitle": "likestop-topology",
    "cacheVersion": "1"
  },
  "analytics": {
    "enabled": true,
    "binding": "ANALYTICS",
    "dataset": "likestop_analytics"
  },
  "secrets": ["WMATA_API_KEY", "MBTA_API_KEY", "TFL_APP_KEY"],
  "maintenance": {
    "title": "Likestop prototype paused",
    "message": "This transit prototype is temporarily offline. Try again later."
  }
}
```

### 3.1 Fields

| Field | Meaning |
|-------|---------|
| `project` | Human label used in log output |
| `accountId` | Optional Cloudflare account id; environment variable wins |
| `worker.name` | Worker name; forms the `workers.dev` hostname with the account subdomain |
| `worker.entry` | Worker source path relative to the repo root |
| `worker.compatibilityDate` | Wrangler compatibility date |
| `worker.workersDev` | Publish on `workers.dev`; keep `true` for the prototype |
| `worker.workersDevSubdomain` | Account-level subdomain used to derive the fallback URL |
| `worker.publicUrl` | Page-facing Worker URL; update if the account subdomain differs |
| `worker.serviceEnabledVar` | Var name the Worker reads to implement the stop switch |
| `worker.kvBinding` | KV binding name in the generated `wrangler.toml` |
| `pages.project` | Pages project name; the URL is `https://<project>.pages.dev` |
| `pages.branch` | Production branch for Pages deploys |
| `pages.customDomain` | Optional custom domain, added to the Worker CORS allowlist |
| `pages.include` | Files/directories copied into the Pages artifact |
| `pages.indexFrom` | File copied to `index.html` in the artifact |
| `api.version` | Version prefix the Worker serves, normally `v1` |
| `api.allowedOrigins` | Extra CORS origins; the Pages URL is added automatically |
| `topology.kvNamespaceTitle` | KV namespace title used for create/lookup |
| `topology.cacheVersion` | Cache version passed to the Worker |
| `analytics.enabled` | Include the Analytics Engine binding when deploying |
| `analytics.binding` | Analytics Engine binding name, normally `ANALYTICS` |
| `analytics.dataset` | Analytics Engine dataset name |
| `secrets` | Names uploaded from `.dev.vars` during `start` |
| `maintenance` | Text rendered by the maintenance Pages deployment |

The Pages origin (`https://<pages.project>.pages.dev`) and `pages.customDomain` are added to the generated `ALLOWED_ORIGINS` automatically. Do not duplicate them in `api.allowedOrigins` unless needed.

### 3.2 Local overrides

Use `cloudflare/config.local.json` for machine-specific values:

```json
{
  "accountId": "0123456789abcdef0123456789abcdef",
  "worker": {
    "workersDevSubdomain": "my-short-name",
    "publicUrl": "https://api.my-short-name.workers.dev"
  }
}
```

The local file is deep-merged over `config.json`. Arrays replace, not append. It is git-ignored.

Environment variables also work:

```bash
export CLOUDFLARE_ACCOUNT_ID=...
export CLOUDFLARE_API_TOKEN=...   # non-interactive use; skips wrangler login
export WRANGLER=/path/to/wrangler # optional binary override
```

## 4. Secrets

Never put provider keys in `config.json` or `config.local.json`.

```bash
cp cloudflare/.dev.vars.example cloudflare/.dev.vars
$EDITOR cloudflare/.dev.vars
```

```dotenv
WMATA_API_KEY=...
MBTA_API_KEY=...
TFL_APP_KEY=...
```

`start` deploys the Worker first, then uploads each non-empty secret from `.dev.vars` with `wrangler secret put`. The values are passed on stdin and are not printed or logged. Missing secrets produce a warning; existing Cloudflare secrets are left alone if the local file is incomplete.

`.dev.vars`, `config.local.json`, and `.state/` are git-ignored.

## 5. Lifecycle

| Command | Cloudflare actions | Result |
|---------|--------------------|--------|
| `setup` | Check Wrangler and login; create the KV namespace; create the Pages project; write state | Resources exist, nothing deployed |
| `start` | Generate `server/wrangler.toml` with `SERVICE_ENABLED="true"`; deploy the Worker; upload secrets; build and deploy the Pages site | Environment online |
| `stop` | Generate `server/wrangler.toml` with `SERVICE_ENABLED="false"`; deploy the Worker; deploy a maintenance Pages site | Environment paused, resources retained |
| `reset` | Confirm; delete the Worker, Pages project, and KV namespace; remove state and generated files; by default run `setup` then `start` | Fresh environment, or empty with `--delete-only` |

`start` and `stop` are idempotent. `setup` is idempotent and does not overwrite a running/stopped phase.

### 5.1 Start

1. Ensure Wrangler, login, KV namespace, and Pages project.
2. Refuse to continue if `worker.entry` does not exist.
3. Generate `server/wrangler.toml` with the KV id, CORS origins, cache version, and `SERVICE_ENABLED="true"`.
4. Run `wrangler deploy` and capture the deployed `workers.dev` URL.
5. Upload secrets from `.dev.vars`.
6. Copy the configured page files into `cloudflare/.state/pages`, add `index.html`, and deploy to Pages.
7. Write `phase: "running"` and the deployed URLs to state.

If the account has not enabled Analytics Engine, `start` catches the
`no_access_to_analytics_engine` error and redeploys without the `ANALYTICS` binding,
leaving tracking dormant. Enable Analytics Engine in the Cloudflare dashboard and rerun
`start` to activate it.

If the deployed Worker URL differs from `worker.publicUrl`, the script records the actual URL and prints a warning to update `config.json`.

### 5.2 Stop

1. Require the Worker source to exist.
2. Generate `server/wrangler.toml` with `SERVICE_ENABLED="false"`.
3. Deploy the Worker. The Worker must return `503` for API routes when the flag is `"false"`.
4. Generate `cloudflare/.state/maintenance` with the configured title/message as both `index.html` and `likestop.html`.
5. Deploy the maintenance site to the same Pages project and production branch.
6. Write `phase: "stopped"`.

Stop keeps KV data and Worker secrets, so `start` does not need to re-create resources. Each stop is a Pages deployment, so do not call it in a loop; the Pages free plan limits monthly deployments.

### 5.3 Reset

`reset` is destructive. It removes the Worker, the Pages project, the KV namespace, `cloudflare/.state/`, and the generated `server/wrangler.toml`. It never deletes `config.json`, `config.local.json`, or `.dev.vars`.

Default behavior: delete, then `setup` + `start`, leaving a clean online environment.

Flags:

```bash
npm --prefix cloudflare run reset -- --yes             # clean online reset
npm --prefix cloudflare run reset -- --yes --offline   # clean reset, leave stopped
npm --prefix cloudflare run reset -- --yes --delete-only
```

- `--yes` skips the confirmation prompt.
- `--offline` recreates resources and leaves the environment in maintenance mode.
- `--delete-only` deletes resources and local state, then stops. Run `setup` and `start` later.

Without `--yes`, the script prompts when stdin is a TTY. Non-interactive runs require `--yes`.

## 6. State and generated files

`cloudflare/.state/state.json` is the only authoritative local record of deployed resources:

```json
{
  "phase": "running",
  "kvNamespaceId": "abc123",
  "workerUrl": "https://api.likestop.workers.dev",
  "pagesUrl": "https://likestop-prototype.pages.dev",
  "updatedAt": "2026-12-07T12:00:00.000Z"
}
```

It contains no secrets. It is git-ignored and can be deleted safely; `setup` rebuilds it and KV lookup falls back to the namespace title.

Generated paths:

- `server/wrangler.toml` — Worker name, entry, compatibility date, `workers_dev`, vars, and KV binding. Regenerated by every `start`/`stop`.
- `cloudflare/.state/pages/` — the static Pages artifact assembled from `pages.include`.
- `cloudflare/.state/maintenance/` — the generated maintenance site.

If `server/wrangler.toml` is committed accidentally, remove it; it contains account-specific KV ids and public URLs, not secrets, but it is still generated state.

## 7. Prerequisites and first run

```bash
npm --prefix cloudflare install
cp cloudflare/.dev.vars.example cloudflare/.dev.vars
$EDITOR cloudflare/.dev.vars
$EDITOR cloudflare/config.json
npm --prefix cloudflare run setup
npm --prefix cloudflare run start
```

`npm --prefix cloudflare install` installs a pinned Wrangler in `cloudflare/node_modules/.bin`, which the npm scripts put on `PATH`. To run without npm:

```bash
node scripts/cloudflare/setup.mjs
node scripts/cloudflare/start.mjs
```

In that case `wrangler` must be installed globally or `WRANGLER` must point at it.

First-run checks:

- `wrangler whoami` succeeds, or `CLOUDFLARE_API_TOKEN` is set.
- The `workers.dev` account subdomain is set in the Cloudflare dashboard. The account subdomain is separate from the Worker name and is shared by every Worker in the account.
- `worker.publicUrl` matches `<worker.name>.<workersDevSubdomain>.workers.dev`.
- `server/src/index.js` exists and implements the `SERVICE_ENABLED` contract.
- The page points at `worker.publicUrl` + `/v1`.

## 8. Worker contract required by the scripts

The generated config sets these vars and bindings:

```toml
[vars]
SERVICE_ENABLED = "true"
ALLOWED_ORIGINS = "https://likestop-prototype.pages.dev,http://localhost:8000"
CACHE_VERSION = "1"
API_VERSION = "v1"

[[kv_namespaces]]
binding = "TOPOLOGY"
id = "<namespace-id>"

[[analytics_engine_datasets]]
binding = "ANALYTICS"
dataset = "likestop_analytics"
```

`server/src/index.js` must:

- return `503` for API routes when `env.SERVICE_ENABLED !== "true"`;
- parse `ALLOWED_ORIGINS` as a comma-separated list and emit CORS headers;
- use `env.TOPOLOGY` for KV-backed static topology;
- read provider secrets from `env.WMATA_API_KEY`, `env.MBTA_API_KEY`, `env.TFL_APP_KEY`;
- write anonymous events to `env.ANALYTICS` when the binding is present;
- implement the provider allowlist, secret injection, caching, and MTA `%2F` handling from `SERVER-DESIGN.md`.

The Worker implementation lives at `server/src/index.js`. `start` and `stop` still fail early with a clear message if `worker.entry` is missing.

## 9. Pages artifact

Pages is deployed by direct upload, so no build command is needed. The scripts assemble a clean artifact:

1. Clear `cloudflare/.state/pages`.
2. Copy each entry in `pages.include` from the repo root.
3. Copy `pages.indexFrom` to `index.html` if there is no index.
4. Deploy with `wrangler pages deploy <dir> --project-name <project> --branch <branch>`.

Wrangler 4.171+ delegates new Pages projects to Workers by default. `setup` passes `--force` only for the one-time `pages project create`, which keeps the project on the direct Pages path; later deploys run normally.

The artifact contains only the page and its runtime assets: `likestop.html`, `js/`, `css/`, `img/`, `webfonts/`, and `favicon.ico` by default. Tests, design comparisons, scripts, and git metadata are not uploaded.

The default Pages URL is `https://<pages.project>.pages.dev`. The Worker's generated `ALLOWED_ORIGINS` includes it automatically.

## 10. Free-plan limits

The lifecycle is designed around the free plan:

- Workers: 100,000 requests/day and 10 ms CPU per invocation.
- KV: 100,000 reads/day, 1,000 writes/day, 1 GB.
- Pages: free static hosting, with a monthly deployment limit. Avoid repeated `stop`/`start`/`reset` cycles.
- No custom domain, Cache Rules, Tiered Cache, Access, R2, or Durable Objects.

`stop` is a maintenance-mode deploy, not a delete. It continues to consume minimal Worker requests when someone opens the paused page, but it preserves KV and secrets. Use `reset --delete-only` to remove all resources and stop usage entirely.

## 11. Non-interactive and CI use

```bash
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
npm --prefix cloudflare run setup
npm --prefix cloudflare run start
```

CI must also provide secret values through its own secret store and write `cloudflare/.dev.vars`, or upload the Worker secrets separately before `start`. Do not commit `.dev.vars`.

For a hidden test environment, use a different `worker.name`, `pages.project`, and `topology.kvNamespaceTitle` via `config.local.json` or a CI-specific config file.

## 12. Failure recovery

| Symptom | Likely cause | Action |
|---------|--------------|--------|
| `wrangler` not found | Dependencies not installed | `npm --prefix cloudflare install` |
| Login or account selection fails | No Wrangler session, multiple accounts | `wrangler login`, or set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` |
| KV lookup fails after state loss | Namespace title has duplicates or was deleted | Create a fresh namespace with `setup`; update `topology.kvNamespaceTitle` if needed |
| Pages create fails | Project already exists with a different branch | Update `pages.project` or delete the old project |
| Worker deploy fails | Missing entry or invalid `wrangler.toml` | Implement `worker.entry`; rerun `start` to regenerate config |
| Stop does not pause the API | Worker ignores `SERVICE_ENABLED` | Update the Worker to return `503` when the flag is not `"true"` |
| URL in state differs from config | Account subdomain differs | Update `worker.workersDevSubdomain` and `worker.publicUrl` |
| Quota exhausted | Too many requests or deploys | Run `stop` or `reset --delete-only`; wait for the daily/monthly reset |

## 13. Acceptance checks

1. `npm --prefix cloudflare run setup` creates one KV namespace and one Pages project, and writes `.state/state.json` without deploying.
2. A second `setup` is idempotent and does not create duplicates.
3. `start` generates `server/wrangler.toml` with `SERVICE_ENABLED = "true"`, deploys the Worker, uploads secrets, and deploys the Pages artifact.
4. The Pages artifact contains `index.html`, `likestop.html`, `js/`, `css/`, `img/`, `webfonts/`, and `favicon.ico`, but not tests or scripts.
5. `stop` generates `SERVICE_ENABLED = "false"`, deploys the Worker, and replaces the Pages site with the maintenance page.
6. `start` after `stop` restores the site and the API without recreating KV or Pages.
7. `reset --yes --delete-only` removes the Worker, Pages project, KV namespace, state, and generated config, but leaves `config.json`, `config.local.json`, and `.dev.vars`.
8. `reset --yes` returns a working online environment with new resources.
9. No command prints a provider secret.
10. A stopped Worker returns `503` and CORS headers on `/v1/*`; the maintenance page loads at both `/` and `/likestop.html`.
