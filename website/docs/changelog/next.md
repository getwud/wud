---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🚀 [API] Expose `GET /api/openapi.json` alongside `/api/openapi.yaml` and document Bearer API tokens, `/api/profile/tokens`, `/api/users`, and `POST /api/containers/watch?async=true` in OpenAPI 3.0.3
- 🚀 [UI] Default to the system theme (`prefers-color-scheme`) when no theme preference is stored (fixes #1689)
- 🚀 [WATCHER] Add configurable per-SemVer-kind cool-down delays (`patch`, `minor`, `major`) across Docker, Swarm, Kubernetes, and Nomad watchers (#1667)
- 🚀 [WATCHER] Add `matured` cool-down strategy (`DELAYSTRATEGY=matured` / `watch.delay.strategy=matured` and `DELAYMAXCANDIDATES`) to offer the newest candidate tag that has already matured (#1685)
- 🚀 [WATCHER] Add `wud.version.source` to read the version from a chosen label or environment variable built into the image
- 🚀 [WATCHER] Add `wud.version.source=tag:semver` to identify versions by matching image digests to stable SemVer tags
- 🐛 [CORE] Report `unknown` for digest updates that change only the fourth version component and prevent the UI from showing an explicit `unknown` as a rebuild
- 🐛 [REGISTRY] Abort tag pagination on HTTP 429 after retries instead of returning partial tag lists, and handle sub-second/duration `Retry-After` headers (ref #1552)
- 🐛 [REGISTRY] Keep direct manifest digests and config metadata tied to the same response bytes.
- 🐛 [TRIGGER] Split long Discord notifications so that a large batch is no longer rejected with HTTP 400 (ref #534)
- 🐛 [TRIGGER] Automatically remove the `wud-self-update` helper container after a successful self-update and prune the superseded WUD image when `prune` is enabled (fixes #1671)
- 🐛 [TRIGGER] Restart Docker Compose services using `network_mode: service:<other>` when a rollback restores the service whose network they share before they were updated themselves
- 🐛 [UI] Improve light mode text and color contrast to meet WCAG AA standards
- 🐛 [WATCHER] Prevent false digest updates after a temporary failure to resolve the local manifest in Docker, Swarm, Kubernetes, and Nomad.
- 📚 [DOCS] Add `/store` bind mount to quickstart examples (#1531)
- 📚 [DOCS] Add `llms.txt` and `llms-full.txt` documentation indexes, official WUD Agent Skill (`skills/wud/SKILL.md`), AI & LLM integration guide, and fix broken OpenAPI download link
