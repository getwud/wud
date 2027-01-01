---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🚀 [TRIGGER] Add an opt-in `checkfailure` event to be notified when a container can no longer be checked for updates (fixes #572)
- 🐛 [MCP] Compare allowlisted `Origin` headers case-insensitively per RFC 6454 (#1736)
- 🐛 [TRIGGER] Match Docker Compose service images on reference boundaries to avoid rewriting the wrong service (#1752)
- 🐛 [UI] Keep the copy buttons of the update tag and digest visible next to their titles instead of being cut off by long values
- 🐛 [UI] Show containers whose update check failed instead of reporting them as up to date (fixes #419)
