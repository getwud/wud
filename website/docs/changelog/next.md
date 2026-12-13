---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🚀 [CORE] Auto-discover container upstream source and documentation links from OCI (`org.opencontainers.image.source`, `org.opencontainers.image.documentation`, `org.opencontainers.image.url`) and legacy (`org.label-schema.vcs-url`) image labels with strict HTTP(S) URL sanitization (refs #1620)
- 🚀 [UI] Add one-click upstream source link in the containers table and a contextual quick-links bar in the container detail drawer (refs #1620)
- 🚀 [UI] Show compact container cards on phones with wrapping version tags, expandable details, and a tap-to-filter update count.
- 🚀 [WATCHER] Configure Docker tag filters centrally per container name with `CONTAINERTAGS`.
- 🚀 [CORE/UI] Add opt-in verified version evidence for supported image publishers, including numbered release aliases, source revisions, development builds, and component versions. Preserve configured tags, publisher metadata, and existing update detection (`WUD_VERSIONEVIDENCE_ENABLED=true`).
- 🚀 [CORE] Add optional meaningful update classification (`WUD_UPDATECLASSIFICATION_ENABLED=true`).
- 🚀 [TRIGGER] Add meaningful-only ntfy notifications with persistent delivery state and duplicate change prevention across image rebuilds.
- 🚀 [TRIGGER] Add optional per-update ntfy enrichment with bounded evidence waiting, verified publisher release highlights, and persistent candidate receipts.
- 🚀 [UI] Display verified package, security, and base image evidence.
- 🐛 [CORE/TRIGGER] Preserve coexisting publisher package versions, explain inventory lookup failures, and include bounded dependency version details in evidence-aware ntfy notifications.
- 🚀 [TRIGGER] Include bounded publisher commit highlights for verified build comparisons.
- 🐛 [REGISTRY] Include the current running tag in GHCR/LSCR/TrueForge semver cursor tag results, scope the cursor tag cache per tag, and expose `semvercursor` configuration on LSCR and TrueForge registries (fixes #1614)
- 🐛 [TRIGGER] Handle Docker Engine HTTP 304 `container already stopped` errors during Docker and Docker Compose rollback so already-stopped replacement containers do not abort rollback (fixes #1630)
- 🐛 [TRIGGER] Preserve supported HTML tags and valid entities when using `MESSAGEFORMAT=HTML` in the Telegram trigger while escaping unsupported tags, invalid attributes, malformed markup, and bare `&`, `<`, and `>` characters (fixes #1616)
- 🐛 [TRIGGER] Persist image preload state across watch cycles, coalesce concurrent preload pulls, verify local image cache before re-pulling, and scope Docker Compose preloads to local matching stacks (fixes #1617)
- 🐛 [UI] Keep container details beside the phone navigation rail and wrap long update values.
