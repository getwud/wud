---
title: AI & LLM Integrations
description: Use WUD with AI coding agents (llms.txt, Agent Skill, OpenAPI JSON) and enrich container update notifications with LLMs via HTTP webhooks.
---

# AI & LLM Integrations

WUD ships machine-readable documentation, an official Agent Skill, and a structured OpenAPI 3.0.3 contract so AI coding assistants and local automation pipelines can configure, validate, and query WUD reliably.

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
