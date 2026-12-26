---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🚀 [API] Add `GET /api/containers/:id/history` endpoint returning normalized container check and update history
- 🚀 [API] Expose `GET /api/openapi.json` alongside `/api/openapi.yaml` and document Bearer API tokens, `/api/profile/tokens`, `/api/users`, and `POST /api/containers/watch?async=true` in OpenAPI 3.0.3
- 🚀 [CORE] Add deterministic OCI metadata enrichment: extract `org.opencontainers.image.revision` on local and remote images, fall back `org.opencontainers.image.url` to `upstreamUrl` for clean GitHub/GitLab/Codeberg repositories, and derive default `changelogUrl` release links
- 🚀 [CORE] Migrate SQLite storage from `better-sqlite3` to native Node.js `node:sqlite` (`DatabaseSync`) with `drizzle-orm` v1, removing native C++ build tools from Docker builds
- 🚀 [CORE] Replace `axios` and legacy proxy agents (`http-proxy-agent`, `https-proxy-agent`, `socks-proxy-agent`, `proxy-from-env`) with an internal Node.js 26 `undici`-based HTTP client across all triggers, watchers, and registries
- 🚀 [CORE] Replace `sort-es` and `@slack/web-api` with native Node.js 26 APIs (`localeCompare`, `fetch`) and remove `nodemon` and `jiti` dev dependencies
- 🚀 [CORE] Upgrade Node.js runtime to v26 LTS
- 🚀 [MCP] Add opt-in embedded stateless MCP server at `/mcp` (`WUD_MCP_ENABLED=true`) with read-only tools, resources, prompts, Origin validation, stateless Bearer/OIDC/Basic auth, and per-token rate limiting
- 🚀 [MCP] Add `manage` (`run_watch`, `snooze_container`, `unsnooze_container`) and `full` (`run_container_trigger`, `run_batch_trigger` with `dryRun: true` default) MCP write tools with defense-in-depth RBAC/token-scope filtering, concurrency locks, and structured audit logging
- 🚀 [TRIGGER] Show image versions alongside digests in default individual and batch update notifications
- 🚀 [UI] Default to the system theme (`prefers-color-scheme`) when no theme preference is stored (fixes #1689)
- 🚀 [WATCHER] Add configurable per-SemVer-kind cool-down delays (`patch`, `minor`, `major`) across Docker, Swarm, Kubernetes, and Nomad watchers (#1667)
- 🚀 [WATCHER] Add `matured` cool-down strategy (`DELAYSTRATEGY=matured` / `watch.delay.strategy=matured` and `DELAYMAXCANDIDATES`) to offer the newest candidate tag that has already matured (#1685)
- 🚀 [WATCHER] Add `wud.version.source` to read the version from a chosen label or environment variable built into the image
- 🚀 [WATCHER] Add `wud.version.source=tag:semver` to identify versions by matching image digests to stable SemVer tags
- 🐛 [API] Fix `POST /api/containers/:id/watch` watcher lookup to support non-Docker watchers (Kubernetes, Nomad, Swarm)
- 🐛 [CORE] Report `unknown` for digest updates that change only the fourth version component and prevent the UI from showing an explicit `unknown` as a rebuild
- 🐛 [REGISTRY] Abort tag pagination on HTTP 429 after retries instead of returning partial tag lists, and handle sub-second/duration `Retry-After` headers (ref #1552)
- 🐛 [REGISTRY] Keep direct manifest digests and config metadata tied to the same response bytes.
- 🐛 [TRIGGER] Split long Discord notifications so that a large batch is no longer rejected with HTTP 400 (ref #534)
- 🐛 [TRIGGER] Automatically remove the `wud-self-update` helper container after a successful self-update and prune the superseded WUD image when `prune` is enabled (fixes #1671)
- 🐛 [TRIGGER] Restart Docker Compose services using `network_mode: service:<other>` when a rollback restores the service whose network they share before they were updated themselves
- 🐛 [TRIGGER] Pull all images of a Docker Compose project before recreating its first service when rollback is enabled, so that a failed pull no longer interrupts a half-updated project
- 🐛 [UI] Improve light mode text and color contrast to meet WCAG AA standards
- 🐛 [WATCHER] Prevent false digest updates after a temporary failure to resolve the local manifest in Docker, Swarm, Kubernetes, and Nomad.
- 📚 [DOCS] Add `/store` bind mount to quickstart examples (#1531)
- 📚 [DOCS] Add `llms.txt` and `llms-full.txt` documentation indexes, official WUD Agent Skill (`skills/wud/SKILL.md`), AI & LLM integration guide, and fix broken OpenAPI download link
