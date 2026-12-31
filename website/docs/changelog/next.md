---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- ⚠️ [AUTH] Remove OIDC Bearer access-token authentication on API and MCP endpoints; use scoped Personal API Tokens (`wud_...`) for Bearer authentication instead
- 🚀 [REGISTRY] Enable zero-config support for the public Gitea Container Registry (`docker.gitea.com`)
- 🚀 [WATCHER] Recognize compound image versions such as `5.1.4_v2.0.11` and show both parts in default digest notifications
- 🐛 [AUTH] Add `SameSite=Lax` session cookie attribute and CSRF `Sec-Fetch-Site` / `Origin` validation for state-changing requests
- 🐛 [AUTH] Enforce API token scopes across all `/api`, `/auth`, and `/metrics` endpoints and validate `scopes` and `expiresAt` when creating tokens (fixes #1726)
- 🐛 [CONFIG] Parse triggers configured through indexed environment variables (for example `WUD_TRIGGER_..._HOOKS_0_PHASE`) as arrays instead of objects, so hooks are no longer rejected with `"hooks" must be an array` (fixes #1719)
- 🐛 [CORE] Bypass the proxy again for `*.domain` entries in `NO_PROXY`, which 9.12.0 ignored
- 🐛 [REGISTRY] Pause version tag lookups again after an HTTP 429 without `Retry-After`, which 9.12.0 no longer did
- 🐛 [SECURITY] Restrict component configuration details, log streaming, and MCP configuration inspection to `admin` users and mask sensitive trigger commands, hooks, and URL credentials/paths/queries (GHSA-8856-v75j-hjw2)
- 🐛 [TRIGGER] Recreate Docker containers using `network_mode: container:<target>` when their network provider container is updated by the Docker trigger, with topological wave ordering in batch mode (#1721)
- 🐛 [UI] Fix text wrapping and excess spacing on mobile dashboards and remove the extra button border from container cards
- 🐛 [UI] Hide unchanged OCI version tooltip on tag-based container updates
