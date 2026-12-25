---
title: AI & LLM Integrations
description: Use WUD with AI coding agents (Embedded MCP Server, llms.txt, Agent Skill, OpenAPI JSON) and enrich container update notifications with LLMs via HTTP webhooks.
---

# AI & LLM Integrations

WUD ships an opt-in embedded **Model Context Protocol (MCP)** server, machine-readable documentation, an official Agent Skill, and a structured OpenAPI 3.0.3 contract so AI coding assistants and local automation pipelines can configure, validate, and query WUD reliably.

---

## Embedded MCP Server (`/mcp`)

WUD includes a built-in, **stateless Streamable HTTP MCP server** (protocol versions `2025-06-18` and `2025-03-26`) mounted at `/mcp` when explicitly enabled. It requires zero extra containers or sidecars and reuses WUD's existing authentication and RBAC stack.

### Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `WUD_MCP_ENABLED` | `false` | Set to `true` to mount the embedded MCP endpoint at `POST /mcp`. |
| `WUD_MCP_MODE` | `readonly` | Controls the maximum exposed tool tier: `readonly` (inspection only), `manage` (adds watch & snooze management), or `full` (adds trigger execution with `dryRun: true` by default). |
| `WUD_MCP_RATELIMIT` | `60` | Maximum MCP requests per 60-second window per token/user/IP. Set to `0` to disable. |
| `WUD_MCP_ALLOWED_ORIGINS` | *(same-origin only)* | Optional comma-separated list of allowed `Origin` headers for browser-based MCP clients (or `*` to allow all). Requests without an `Origin` header (CLI/desktop clients) are always allowed. |

```yaml
services:
  wud:
    image: getwud/wud
    environment:
      - WUD_MCP_ENABLED=true
      - WUD_MCP_MODE=readonly
      - WUD_MCP_RATELIMIT=60
```

### Security Model

- **Opt-in & Read-Only by Default**: `/mcp` is not mounted unless `WUD_MCP_ENABLED=true`.
- **Stateless Authentication Only**: Browser session cookies (`connect.sid`) are strictly rejected on `/mcp` to prevent CSRF. Clients must send an `Authorization` header:
  - **Recommended**: a dedicated **`ro`** user or **`read`-scoped** Personal API Token (`Authorization: Bearer wud_...`) created in **My Profile → Personal API Tokens** (or `POST /api/profile/tokens`).
  - OIDC `Bearer` access tokens and HTTP `Basic` credentials are also supported when configured.
- **Defense-in-Depth RBAC & Scopes**: Write tools (`manage` and `full` tiers) require **both** the server `WUD_MCP_MODE` to allow the tier **and** an authenticated caller with `rw` or `admin` role plus a `write`-scoped Personal API Token (or OIDC/Basic write credentials). Callers with a `ro` role or a `read`-only token never see write tools in `tools/list` and are refused if they invoke them directly.
- **Safe-by-Default Trigger Execution (`dryRun: true`)**: Both `run_container_trigger` and `run_batch_trigger` default to `dryRun: true`, returning a full eligibility preview (snooze state, cool-down state, upstream-tracking refusal, and resolved rollback configuration) with zero side effects. Triggers must also be explicitly associated with the target container(s) (`wud.trigger.include` / `exclude`), and concurrent operations on the same targets are prevented by in-flight locks.
- **Origin Validation & Rate Limiting**: Cross-origin browser requests are blocked unless explicitly allowlisted via `WUD_MCP_ALLOWED_ORIGINS`, and requests are rate-limited per API token/user.
- **Secret Masking & Structured Audit Logs**: Watcher, registry, and trigger configurations returned by MCP tools and resources always pass through WUD's secret-masking layer, and every MCP request is logged with structured audit metadata (`user`, `role`, `tokenId`, `tool`, `dryRun`, `targetIds`, `triggerId`, `overrideCooldown`) without logging raw secrets or container labels.

### Client Configuration Examples

#### Claude Code

```bash
claude mcp add --transport http wud http://localhost:3000/mcp \
  --header "Authorization: Bearer ${WUD_RO_TOKEN}"
```

#### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "wud": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer ${env:WUD_RO_TOKEN}"
      }
    }
  }
}
```

#### Antigravity (`mcp_config.json`)

```json
{
  "mcpServers": {
    "wud": {
      "serverUrl": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer wud_your_readonly_token"
      }
    }
  }
}
```

#### Home Assistant (MCP Client Integration)

1. Go to **Settings → Devices & Services → Add Integration → Model Context Protocol**.
2. Set the server URL to `http://<wud-host>:3000/mcp`.
3. Provide the header `Authorization: Bearer wud_your_readonly_token`.

#### Stdio-Only Clients via `mcp-remote`

```json
{
  "mcpServers": {
    "wud": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:3000/mcp",
        "--header",
        "Authorization: Bearer wud_your_readonly_token"
      ]
    }
  }
}
```

### Available Tools, Resources & Prompts

#### Tools (Read-Only)

- `get_update_summary` — Fleet-wide summary of containers, pending updates by SemVer kind, snoozed/cooling-down counts, errors, and watcher/stack breakdowns (`watcher?`, `stack?`).
- `list_containers` — Compact container listing with filters (`updateAvailable`, `watcher`, `stack`, `status`, `semverDiff`, `isSnoozed`, `isCoolingDown`, `hasError`, `search`, `includeLabels`, `limit`, `offset`).
- `get_container` — Detailed inspection by `id` or `name` (with optional `watcher` disambiguation), including `compareUrl` (when GitHub/GitLab/Codeberg `upstreamUrl` and differing Git SHAs are available), `associatedTriggers`, and `recentHistory`.
- `get_container_history` — Normalized check and update history for a container (`id`, `limit?`).
- `list_watchers` — Configured watchers (secrets masked).
- `list_triggers` — Configured triggers (secrets masked) with `supportsBatch`, `supportsSimulation`, and `isMutating` capability flags.
- `list_registries` — Configured registries (secrets masked).

#### Tools (`manage` Mode — Requires `rw`/`admin` + `write` Scope)

- `run_watch` — Trigger a fresh update check globally, for a specific watcher (`watcher`), or for a single container (`containerId`, mutually exclusive with `watcher`). Supports synchronous execution (`async: false`, default) and deduplicated background execution (`async: true`).
- `snooze_container` — Snooze updates for a container (`id`) using a relative `duration` (e.g. `"24h"`, `"7d"`) or a future epoch timestamp `until` (mutually exclusive), with optional `version` (defaults to `result.tag` or `result.digest`).
- `unsnooze_container` — Clear an active snooze for a container (`id`).

#### Tools (`full` Mode — Requires `rw`/`admin` + `write` Scope)

- `run_container_trigger` — Preview (`dryRun: true`, default) or execute (`dryRun: false`) an associated trigger (`triggerType`, `triggerName`) for a single container (`containerId`), with optional `overrideCooldown` (default `false`). Refuses unassociated triggers, snoozed containers, active cool-downs (unless overridden), and pull-based triggers on upstream-tracked local images.
- `run_batch_trigger` — Preview (`dryRun: true`, default) or execute (`dryRun: false`) a batch-capable trigger (`triggerType`, `triggerName`) across 1–100 containers (`containerIds`), partitioning targets into `eligible` and `skipped` with reasons, with optional `overrideCooldown` (default `false`).

#### Resources

- `wud://summary` — Fleet update summary JSON.
- `wud://containers` — Compact list of all monitored containers.
- `wud://containers/{id}` — Detailed single container JSON with recent history.
- `wud://watchers` — Configured watchers JSON.
- `wud://triggers` — Configured triggers JSON.
- `wud://registries` — Configured registries JSON.

#### Prompts

- `triage_updates` (`watcher?`) — Triage pending updates grouped by SemVer risk and release notes.
- `plan_stack_update` (`stack` required) — Build an ordered update plan for a Compose stack.
- `diagnose_errors` (`watcher?`) — Diagnose watch and registry check errors.

---

## Using WUD with AI Coding Assistants

### 1. Documentation Indexes (`llms.txt` & `llms-full.txt`)

The WUD documentation site publishes `llmstxt.org`-compliant Markdown indexes alongside every release:

- **Curated index**: `https://getwud.app/llms.txt`
- **Full documentation dump**: `https://getwud.app/llms-full.txt`
- **OpenAPI 3.0.3 spec (YAML)**: `https://getwud.app/openapi.yaml`

Point your AI assistant (Cursor, Claude Code, Antigravity, OpenHands, or any web-enabled chat tool) to `https://getwud.app/llms.txt` so it uses current WUD v9 conventions instead of outdated v5/v6 patterns.

### 2. Official Agent Skill (`skills/wud/SKILL.md`)

WUD includes a portable [Agent Skill](https://github.com/getwud/wud/blob/main/skills/wud/SKILL.md) covering:

- Adding `wud.*` Docker Compose labels and `getwud.app/*` Kubernetes annotations.
- Current v9 configuration conventions (`WUD_AUTH_ADMIN_*`, `__FILE` secrets, `/store` SQLite persistence).
- Validating label regexes and registry lookups locally with `WUD_RUN_MODE=oneshot`.
- Querying a live WUD instance safely using a read-only Personal API Token (`Authorization: Bearer wud_...`).

### 3. Machine-Readable Live OpenAPI Spec

Every running WUD instance exposes its OpenAPI 3.0.3 specification without authentication in both formats:

- `GET /api/openapi.json`
- `GET /api/openapi.yaml`

For automated or AI-assisted queries against protected endpoints, create a dedicated **`ro`** user or **`read`-scoped** Personal API Token (`wud_...`) from **My Profile** (or `POST /api/profile/tokens`):

```bash
curl -fsS -H "Authorization: Bearer $WUD_RO_TOKEN" \
  "http://localhost:3000/api/containers"
```

---

## Enriching Update Notifications with an LLM

Instead of building LLM credentials into WUD itself, you can pair WUD's existing [HTTP Webhook trigger](./triggers/http/README.md) with an automation engine (such as **n8n**, **Home Assistant**, or a lightweight webhook script calling **Ollama** or another LLM API) to summarize release notes before forwarding notifications to Discord, Slack, Telegram, or Ntfy.

```mermaid
flowchart LR
  WUD["WUD (HTTP Trigger)"] -->|POST container JSON| Flow["n8n / Home Assistant / Script"]
  Flow -->|Fetch release notes| Changelog["result.changelogUrl / changelogUrl"]
  Flow -->|Summarize breaking changes| LLM["Ollama / LLM API"]
  LLM -->|Concise summary| Notify["Discord / Slack / Telegram / Ntfy"]
```

### Step 1: Attach Changelog Links to Your Containers

Configure `wud.link.changelog` (when not already auto-discovered) so WUD includes a candidate-version release notes URL (`result.changelogUrl`) in the webhook payload:

```yaml
services:
  myapp:
    image: ghcr.io/org/myapp:2.4.1
    labels:
      - wud.link.changelog=https://github.com/org/myapp/releases/tag/v$${major}.$${minor}.$${patch}
```

### Step 2: Configure the WUD HTTP Trigger

Forward update events to your automation webhook using `WUD_TRIGGER_HTTP_*`:

```yaml
services:
  wud:
    image: getwud/wud
    environment:
      - WUD_TRIGGER_HTTP_AI_URL=http://n8n:5678/webhook/wud-update
      - WUD_TRIGGER_HTTP_AI_METHOD=POST
      - WUD_TRIGGER_HTTP_AI_AUTH_TYPE=BEARER
      - WUD_TRIGGER_HTTP_AI_AUTH_BEARER__FILE=/run/secrets/n8n_webhook_token
      - WUD_TRIGGER_HTTP_AI_THRESHOLD=minor
```

### Step 3: Summarize `result.changelogUrl` & `updateKind.semverDiff`

When an update is detected, WUD sends the container JSON payload containing:

- `name` / `displayName` — container name
- `image.tag.value` → `result.tag` — current and candidate tags
- `updateKind.semverDiff` — `patch`, `minor`, `major`, `prerelease`, or `rebuild`
- `result.changelogUrl` (or `changelogUrl` / `upstreamUrl`) — release notes link

In your n8n workflow, Home Assistant automation, or custom script:

1. Fetch the release notes page from `result.changelogUrl` (falling back to `changelogUrl` or GitHub Releases API for `upstreamUrl`).
2. Send a concise prompt to your local **Ollama** instance (or hosted LLM):

   ```json
   {
     "model": "llama3.2",
     "stream": false,
     "prompt": "Container {{name}} has a {{updateKind.semverDiff}} update from {{image.tag.value}} to {{result.tag}}. Summarize the key changes and highlight any breaking changes or required migrations in 3 short bullet points based on these release notes:\n\n{{releaseNotes}}"
   }
   ```

3. Forward the resulting summary alongside the update metadata to your preferred notification channel.
