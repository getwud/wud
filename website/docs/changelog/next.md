---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🐛 [WATCHER] Only read the OCI `org.opencontainers.image.base.name` annotation as the upstream (base) image when the container opts in with the new `wud.image.upstream.oci=true` label; published images carrying that annotation are tracked on their own registry again instead of their base image (fixes #1611)
