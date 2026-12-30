---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🐛 [TRIGGER] Recreate Docker containers using `network_mode: container:<target>` when their network provider container is updated by the Docker trigger, with topological wave ordering in batch mode (#1721)
- 🐛 [UI] Fix text wrapping and excess spacing on mobile dashboards and remove the extra button border from container cards
- 🐛 [UI] Hide unchanged OCI version tooltip on tag-based container updates
