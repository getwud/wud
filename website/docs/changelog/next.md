---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🚀 [WATCHER] Add `wud.version.source` to read the version from a chosen label or environment variable built into the image
- 🐛 [REGISTRY] Keep direct manifest digests and config metadata tied to the same response bytes.
- 🐛 [WATCHER] Prevent false digest updates after a temporary failure to resolve the local manifest in Docker, Swarm, Kubernetes, and Nomad.
