---
name: wud
description: Configure, validate, and query WUD (What's Up Docker?) v9 for Docker Compose, Docker Swarm, Kubernetes, and Nomad container update monitoring and automation. Use when adding wud.* labels, getwud.app/* annotations, configuring WUD v9 env vars, running one-shot scans, or querying the WUD REST API.
---

# WUD (What's Up Docker?) — Agent Skill

Use this skill when working with **WUD v9** (`getwud/wud`) — adding container labels/annotations, writing WUD `docker-compose.yml` or Kubernetes manifests, validating configuration in headless one-shot mode, or querying a live WUD instance via its REST API.

- Official docs index for LLMs: `https://getwud.app/llms.txt`
- Full documentation dump: `https://getwud.app/llms-full.txt`
- Static OpenAPI 3.0.3 spec: `https://getwud.app/openapi.yaml`

---

## 1. WUD v9 Conventions (Avoid Deprecated Patterns)

Always use **WUD v9** conventions:

- **Image**: `getwud/wud` (do NOT use legacy `fmartinou/whats-up-docker`).
- **Mandatory Authentication**: WUD v9 enforces authentication on all protected UI/API routes. Bootstrap the initial admin account with:
  - `WUD_AUTH_ADMIN_USER=admin`
  - `WUD_AUTH_ADMIN_PASSWORD=...` (or `WUD_AUTH_ADMIN_PASSWORD__FILE=/run/secrets/wud_admin_password`)
  - Or omit local admin completely when using OIDC with `WUD_AUTH_OIDC_<NAME>_ADMINGROUP`.
  - **Avoid deprecated** `WUD_AUTH_BASIC_*` for new deployments.
- **Persistent SQLite Store**: Always mount `/store` (e.g. `./store:/store` or a named volume) so users, sessions, personal API tokens, snoozes, and cooldown timestamps survive container restarts.
- **Secrets via `__FILE`**: Any WUD environment variable supports the `__FILE` suffix (e.g. `WUD_AUTH_ADMIN_PASSWORD__FILE`, `WUD_AUTH_SESSION_SECRET__FILE`, `WUD_REGISTRY_GHCR_PRIVATE_TOKEN__FILE`) to load secrets from mounted files.
- **Stable Sessions**: Set `WUD_AUTH_SESSION_SECRET` (minimum 32 random characters) so browser sessions persist across upgrades and recreations.
- **Label Prefixes**:
  - **Docker / Docker Compose**: `wud.<property>`
  - **Docker Swarm (`deploy.labels`) / Kubernetes (annotations) / Nomad (`meta`)**: `getwud.app/<property>` (per-container override in multi-container pods/groups: `getwud.app/<property>.<container_name>`).
- **Avoid deprecated labels**: Use `wud.link.doc` and `wud.link.changelog` instead of deprecated `wud.link.template`.

---

## 2. Adding WUD Labels to `docker-compose.yml`

Common production-ready label patterns:

```yaml
services:
  myapp:
    image: ghcr.io/org/myapp:2.4.1-alpine
    labels:
      # Opt-in / opt-out (only needed if WUD_WATCHER_<NAME>_WATCHBYDEFAULT=false or to exclude)
      - wud.watch=true

      # Filter candidate tags (JS RegExp; supports ${major}, ${minor}, ${patch}, ${flavor}, etc.)
      - wud.tag.include=^\d+\.\d+\.\d+-alpine$

      # Transform non-standard tags into SemVer before comparing (regex => replacement)
      # Example: v2.4.1-alpine -> 2.4.1
      - wud.tag.transform=^(\d+\.\d+\.\d+)-alpine$$ => $$1

      # Watch mutable tags (e.g. latest / 2-alpine) by manifest digest
      - wud.watch.digest=false

      # Per-SemVer cool-down delays before surfacing updates (e.g. 6h, 3d, 7d)
      - wud.watch.delay.patch=6h
      - wud.watch.delay.minor=3d
      - wud.watch.delay.major=7d

      # Release notes / changelog URL template (rendered for result.tag too)
      - wud.link.changelog=https://github.com/org/myapp/releases/tag/v$${major}.$${minor}.$${patch}

      # Route updates to specific triggers (comma-separated <type>.<name> or <type>.<name>:<threshold>)
      - wud.trigger.include=discord.alerts:minor,dockercompose.prod:patch
      # Or exclude specific triggers
      - wud.trigger.exclude=docker.autoupdate
```

> **YAML escaping tip**: In `docker-compose.yml`, escape `$` as `$$` so Docker Compose does not interpolate `${major}` or `$1` before passing the label to the container.

### Kubernetes Annotations (`getwud.app/*`)

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: myapp
  annotations:
    getwud.app/watch: "true"
    getwud.app/tag.include: "^\\d+\\.\\d+\\.\\d+$"
    getwud.app/watch.delay.patch: "6h"
    getwud.app/watch.delay.minor: "3d"
    getwud.app/watch.delay.major: "7d"
    getwud.app/link.changelog: "https://github.com/org/myapp/releases/tag/v${major}.${minor}.${patch}"
    # Per-container override in multi-container pods:
    getwud.app/tag.include.sidecar: "^1\\.\\d+\\.\\d+$"
```

---

## 3. Validating Configuration with One-Shot Headless Mode

Use `WUD_RUN_MODE=oneshot` to test label regexes, transforms, and registry lookups locally or in CI without starting a server or creating a SQLite database:

```bash
# Scan local Docker containers once and print JSON array to stdout
docker run --rm \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -e WUD_RUN_MODE=oneshot \
  getwud/wud watch

# Only print containers with an available update, as NDJSON (one JSON object per line)
docker run --rm \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -e WUD_RUN_MODE=oneshot \
  getwud/wud watch --update-available --format=ndjson

# Gate a CI pipeline (exits 1 if any update is available or on technical error)
docker run --rm \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -e WUD_RUN_MODE=oneshot \
  getwud/wud watch --update-available --fail-on-update
```

The JSON output contract is byte-compatible with `GET /api/containers`.

---

## 4. Querying a Live WUD Instance Safely

1. **Discover the live API contract (no auth required)**:
   ```bash
   curl -fsS http://localhost:3000/api/openapi.json
   # or YAML:
   curl -fsS http://localhost:3000/api/openapi.yaml
   ```
2. **Use a scoped Read-Only Personal API Token (`ro` role / `read` scope)**:
   - Create a dedicated `ro` user or a `read`-scoped token (`wud_...`) in **My Profile → Personal API Tokens** (or `POST /api/profile/tokens`).
   - Pass it via `Authorization: Bearer wud_...`. Never embed admin passwords or `write` tokens when only reading container state.
3. **Common read-only queries**:
   ```bash
   # List all monitored containers
   curl -fsS -H "Authorization: Bearer $WUD_TOKEN" \
     "http://localhost:3000/api/containers"

   # Filter by watcher or compose stack
   curl -fsS -H "Authorization: Bearer $WUD_TOKEN" \
     "http://localhost:3000/api/containers?watcher=local&stack=media"

   # Inspect container check and update history (1-200 entries, default 50)
   curl -fsS -H "Authorization: Bearer $WUD_TOKEN" \
     "http://localhost:3000/api/containers/<id>/history?limit=20"

   # Inspect configured watchers, registries, and triggers
   curl -fsS -H "Authorization: Bearer $WUD_TOKEN" "http://localhost:3000/api/watchers"
   curl -fsS -H "Authorization: Bearer $WUD_TOKEN" "http://localhost:3000/api/registries"
   curl -fsS -H "Authorization: Bearer $WUD_TOKEN" "http://localhost:3000/api/triggers"
   ```
4. **Built-in Stateless MCP Server (`/mcp`)**:
   - Enable with `WUD_MCP_ENABLED=true` (optional `WUD_MCP_MODE=readonly|manage|full`, `WUD_MCP_RATELIMIT=60`, `WUD_MCP_ALLOWED_ORIGINS=...`).
   - Connect any Streamable HTTP MCP client (Claude Code, Cursor, Antigravity, Home Assistant, or `mcp-remote`) to `http://localhost:3000/mcp` with `Authorization: Bearer wud_...` (read-only token recommended for inspection; browser cookies are rejected).
   - **`readonly` tools**: `get_update_summary`, `list_containers`, `get_container`, `get_container_history`, `list_watchers`, `list_triggers`, `list_registries`, plus `wud://*` resources and triage/planning/diagnosis prompts.
   - **`manage` tools** (requires `WUD_MCP_MODE=manage|full` **and** `rw`/`admin` role + `write` token scope): `run_watch`, `snooze_container`, `unsnooze_container`.
   - **`full` tools** (requires `WUD_MCP_MODE=full` **and** `rw`/`admin` role + `write` token scope): `run_container_trigger`, `run_batch_trigger`. Always call with `dryRun: true` (the default) first to inspect eligibility, cool-down, and rollback settings before executing with `dryRun: false`.
5. **Triggering an async refresh (requires `rw`/`admin` role + `write` scope)**:
   ```bash
   # Returns 202 Accepted with { "status": "started", "jobId": "..." }
   curl -fsS -X POST -H "Authorization: Bearer $WUD_WRITE_TOKEN" \
     "http://localhost:3000/api/containers/watch?async=true"
   ```
