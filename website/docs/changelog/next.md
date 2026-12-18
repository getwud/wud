---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- ⚠️ [TRIGGER] Block label-defined cross-container `exec` hooks (`target != self`) by default and restrict label-defined `type=trigger` hooks to enabled non-mutating notification triggers (blocking `command`, `docker`, `dockercompose`, and `nomad`); set `WUD_TRIGGER_DOCKER_{name}_ALLOWCROSSCONTAINERHOOKS=true` (or `WUD_TRIGGER_DOCKERCOMPOSE_{name}_ALLOWCROSSCONTAINERHOOKS=true`) to opt back into cross-container label hooks (operator-configured global hooks are unaffected)
- 🚀 [CORE] Auto-discover container upstream source and documentation links from OCI (`org.opencontainers.image.source`, `org.opencontainers.image.documentation`, `org.opencontainers.image.url`) and legacy (`org.label-schema.vcs-url`) image labels with strict HTTP(S) URL sanitization (refs #1620)
- 🚀 [REGISTRY] Add `WUD_REGISTRY_DEFAULTS` to disable or allow-list built-in `*.public` default registries (fixes #1649)
- 🚀 [TRIGGER] Add `WUD_TRIGGER_DOCKER_{name}_ALLOWLABELHOOKS` and `WUD_TRIGGER_DOCKER_{name}_ALLOWCROSSCONTAINERHOOKS` (and `DOCKERCOMPOSE` equivalents) to control label-defined update hook execution
- 🚀 [TRIGGER] Support disabling link previews in the Telegram trigger via `WUD_TRIGGER_TELEGRAM_{trigger_name}_DISABLELINKPREVIEW` (fixes #1656)
- 🚀 [TRIGGER] Support self-update over socket proxy, TCP, and mTLS watchers (`WUD_WATCHER_{name}_HOST`) without mounting the Docker socket (#1647)
- 🚀 [UI] Add a "System" theme option that follows the device's light/dark setting
- 🚀 [UI] Add configurable default items per page via `WUD_SERVER_UI_ITEMSPERPAGE` and user preference persistence (#1640)
- 🚀 [UI] Add one-click upstream source link in the containers table and a contextual quick-links bar in the container detail drawer (refs #1620)
- 🚀 [UI] Show compact container cards on phones with wrapping version tags, expandable details, and a tap-to-filter update count.
- 🚀 [WATCHER] Add `WUD_WATCHER_{watcher_name}_DELAYFROM` and the `wud.watch.delay.from` label to start the update cool-down when WUD first detects the update instead of at the image creation date (Docker and Swarm watchers; `watch.delay.from` label on Swarm services)
- 🚀 [WATCHER] Configure Docker tag filters centrally per container name with `CONTAINERTAGS`.
- 🐛 [CORE] Restrict container link URLs (`wud.link.*`, `linkTemplate`, `link`, `result.link`, `documentationUrl`, `changelogUrl`, `upstreamUrl`, `result.changelogUrl`) to `http:` and `https:` schemes and sanitize all external `:href` bindings in the UI
- 🐛 [REGISTRY] Enforce same-origin validation on pagination links and harden registry URL, Bearer realm, domain matching, and OCI digest handling
- 🐛 [REGISTRY] Include the current running tag in GHCR/LSCR/TrueForge semver cursor tag results, scope the cursor tag cache per tag, and expose `semvercursor` configuration on LSCR and TrueForge registries (fixes #1614)
- 🐛 [TRIGGER] Handle Docker Engine HTTP 304 `container already stopped` errors during Docker and Docker Compose rollback so already-stopped replacement containers do not abort rollback (fixes #1630)
- 🐛 [TRIGGER] Live-verify container label provenance before Docker, Docker Compose, and Nomad trigger actions, strip sensitive labels from newly pulled images during container recreation, and enforce a fail-closed self-container guard on `exec` hooks
- 🐛 [TRIGGER] Persist image preload state across watch cycles, coalesce concurrent preload pulls, verify local image cache before re-pulling, and scope Docker Compose preloads to local matching stacks (fixes #1617)
- 🐛 [TRIGGER] Preserve supported HTML tags and valid entities when using `MESSAGEFORMAT=HTML` in the Telegram trigger while escaping unsupported tags, invalid attributes, malformed markup, and bare `&`, `<`, and `>` characters (fixes #1616)
- 🐛 [TRIGGER] Recreate Docker Compose services using `network_mode: service:<target>` (and `container:<target>`) with freshly resolved network targets when their provider updates or when they are updated directly, and atomically restore containers on start failure even when rollback is disabled (fixes #1650)
- 🐛 [TRIGGER] Write the compose file in place when Docker Compose rollback mode cannot rename the updated file over it, as for a compose file bind-mounted on its own (`EBUSY`/`EXDEV`) (fixes #1648)
- 🐛 [UI] Keep container details beside the phone navigation rail and wrap long update values.
- 🐛 [WATCHER] Emit batch container reports (`wud:container-reports`) after Docker startup and reconnect store reconciliation, container `start` and untracked `rename` events, and single-container API watch requests so batch-mode triggers (including Docker Compose) fire for pending updates without duplicating simple-mode notifications (fixes #1657)
- 🐛 [WATCHER] Enforce Docker image label provenance by stripping sensitive WUD and orchestrator labels inherited from OCI images across all watcher paths, failing closed when image inspection fails
