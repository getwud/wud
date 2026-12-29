---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🐛 [CONFIG] Parse triggers configured through indexed environment variables (for example `WUD_TRIGGER_..._HOOKS_0_PHASE`) as arrays instead of objects, so hooks are no longer rejected with `"hooks" must be an array` (fixes #1719)
