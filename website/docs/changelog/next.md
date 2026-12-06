---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🐛 [REGISTRY] Include the current running tag in GHCR/LSCR/TrueForge semver cursor tag results, scope the cursor tag cache per tag, and expose `semvercursor` configuration on LSCR and TrueForge registries (fixes #1614)
- 🐛 [TRIGGER] Handle Docker Engine HTTP 304 `container already stopped` errors during Docker and Docker Compose rollback so already-stopped replacement containers do not abort rollback (fixes #1630)
