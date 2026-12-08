import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# Digest Watching & Rate Limits

This guide explains how WUD performs image digest analysis, why it affects registry rate limits (particularly on Docker Hub), and how to configure WUD to avoid rate limiting.

---

## 1. How Digest Watching Works

When a container runs an image with a mutable tag (such as `latest`, `nightly`, or `stable`), the tag name never changes even when a new version of the image is published to the registry.

To detect new builds for these tags, WUD inspects the **Image Digest** (the unique cryptographic SHA256 hash of the image manifest).

```mermaid
flowchart LR
    A["Docker Container<br/>(tag: latest)"] -->|Query Container| B("Current Local Digest<br/>sha256:abc...")
    C["Registry API<br/>(e.g. Docker Hub)"] -->|Fetch Remote Manifest| D("Remote Digest<br/>sha256:xyz...")
    B --> E{"Compare Digests"}
    D --> E
    E -->|Digest Changed| F["🎉 Trigger Notifications<br/>New build available!"]
    E -->|Same Digest| G["Container Up to Date"]
```

---

## 2. Docker Hub Rate Limits Explained

Fetching the remote image digest requires querying the _Docker Registry Manifest API_.

:::warning[Docker Hub Pull Rate Limits]
Docker Hub treats manifest requests as **pull operations**, subjecting them to strict rate limits:

- **Anonymous Users**: 100 pulls per 6-hour window (tracked by client IP address).
- **Authenticated Free Users**: 200 pulls per 6-hour window.
- **Paid Pro/Team Users**: Unlimited pulls.

[Official Docker Hub Rate Limits Documentation](https://docs.docker.com/docker-hub/download-rate-limit/)
:::

If you run many containers or have frequent watcher check intervals, anonymous digest polling can quickly exhaust your 100 pull quota, resulting in `429 Too Many Requests` errors from Docker Hub.

---

## 3. Default WUD Digest Polling Rules

To protect you against accidental rate limits out of the box, WUD applies smart defaults based on both the tag format and the registry:

| Image Tag Type | Example Tag | Registry | Default Digest Watching | Why? |
| :--- | :--- | :--- | :--- | :--- |
| **Semver Tags** | `v1.2.3`, `2.4.0` | Any | **Disabled** (`false`) | New versions are released under new tag numbers, which are discovered via lightweight tag list queries without consuming pull quota. |
| **Non-Semver Tags** | `latest`, `dev` | **Docker Hub (`hub`)** | **Disabled** (`false`) | Prevents hitting Docker Hub's strict pull rate limits out of the box, even on mutable tags. |
| **Non-Semver Tags** | `latest`, `dev` | **Other registries** (GHCR, Quay, etc.) | **Enabled** (`true`) | The tag name doesn't change, so digest comparison is the only way to detect new builds. |

:::note[Enabling Digest Watching on Docker Hub]
Because Docker Hub defaults to `false`, mutable tags (such as `latest`) on Docker Hub images will **not** have their digests checked unless you explicitly opt in via one of the following (in order of precedence):

1. **Per container**: Set the `wud.watch.digest=true` label (or `WUD_WATCHER_{name}_CONTAINERDIGESTS` for Docker watchers).
2. **Per Docker Hub registry**: Set `WUD_REGISTRY_HUB_{name}_WATCHDIGEST=true` (for example, `WUD_REGISTRY_HUB_PUBLIC_WATCHDIGEST=true`).
3. **Watcher fallback**: Set `WUD_WATCHER_{name}_WATCHDIGESTDEFAULT=true` (applies when neither container configuration nor registry `WATCHDIGEST` is set).

:::

---

## 4. Best Practices to Prevent Rate Limiting

### Strategy 1: Authenticate with Docker Hub (Doubles Quota)

Configure the [Docker Hub Registry Module](../registries/hub/README.md) with your Docker Hub account and Personal Access Token (PAT). This raises your limit to 200 pulls/6h (or unlimited on paid accounts).

```yaml
environment:
  - WUD_REGISTRY_HUB_MYHUB_LOGIN=your-dockerhub-username
  - WUD_REGISTRY_HUB_MYHUB_PASSWORD=dckr_pat_your_token_here
```

---

### Strategy 2: Customize Digest Watching per Container

For Docker containers, you can also [configure digest watching centrally on WUD](README.md#central-digest-configuration) using `CONTAINERDIGESTS` and exact container names, without changing container labels. Explicit `wud.watch.digest` labels take precedence.

Use the `wud.watch.digest` container label to explicitly enable or disable digest polling for specific containers:

<Tabs>
<TabItem value="docker-compose" label="Docker Compose">

```yaml
services:
  my-app:
    image: my-app:latest
    labels:
      # Disable digest checking for this container to save API calls
      - "wud.watch.digest=false"

  critical-app:
    image: critical-app:1.4.0
    labels:
      # Force digest checking even on a semver tag
      - "wud.watch.digest=true"
```

</TabItem>
<TabItem value="docker" label="Docker">

```bash
docker run -d \
  --name my-app \
  -l "wud.watch.digest=false" \
  my-app:latest
```

</TabItem>
</Tabs>

---

### Strategy 3: Tune Watcher Schedule

Instead of scanning every few minutes, schedule watcher scans at sensible intervals using cron syntax:

```yaml
environment:
  # Check twice daily at 02:00 and 14:00
  - WUD_WATCHER_LOCAL_CRON=0 2,14 * * *
```

See [Container Labels](labels.md) for the complete list of per-container configuration labels.

---

## 5. Verified Version Evidence

Some publishers use moving image tags such as `latest` or `2`
and provide image metadata that does not identify an application
release. WUD can optionally resolve additional version evidence
for supported publishers.

Enable the feature on the WUD service:

```yaml
environment:
  - WUD_VERSIONEVIDENCE_ENABLED=true
```

The feature is disabled by default. It does not enable digest
watching automatically or change update detection, cooldowns,
snoozing, notifications, or automatic update triggers.

### Supported publishers

| Image repository | Configured tag | Evidence |
| :--- | :--- | :--- |
| `ghcr.io/dispatcharr/dispatcharr` | `latest` | Numbered release |
| `docker.io/sportarr/sportarr` | `latest` | Four-part release version |
| `docker.io/louislam/uptime-kuma` | `2` | Numbered version within major release 2 |
| `docker.io/qmcgaw/gluetun` | `latest` | Source revision and supported development lineage |
| `docker.io/tecnativa/docker-socket-proxy` | `latest` | HAProxy component version |

These policies are deliberately restricted to known image
repositories and configured tags. Other repositories retain
their existing version display.

### How evidence is verified

WUD uses immutable image references and validates the
cryptographic digests of registry manifests and image
configuration data. For a multi-platform image, it resolves
the manifest matching the monitored platform.

A numbered release is displayed only when a unique candidate
release alias identifies the same platform manifest and
configuration. The search is limited to six eligible aliases
from a maximum of 30 recent publisher release records.

Installed evidence is also bound to the monitored image ID.
When the image ID identifies a parent image index, WUD
independently verifies that it resolves to the same platform
image.

Build evidence identifies the source revision and creation
date recorded in the verified image configuration. Development
versions additionally require a publisher-declared branch
version and matching source revision ancestry.

Component evidence describes a component included in the image,
not necessarily the version of the application itself.

These checks establish consistency between the image and
publisher metadata. They do not establish publisher signatures,
binary-level application versions, reproducible builds, or
the absence of security vulnerabilities.

### Resource usage and refresh

The optional resolver uses the configured registry client and
shares its request concurrency limits. It does not wait in
the normal registry request queue when all permits are busy.

Additional controls include:

- A maximum of one active evidence resolution job.
- At least one minute between job starts.
- A bounded pending queue of 128 targets.
- A bounded in-memory cache of 128 role entries.
- A 60-second resolution deadline, with shorter HTTP timeouts.
- A maximum of 36 GitHub publisher requests per rolling hour.
- A one-hour publisher backoff after HTTP 403 or 429 responses.
- A 15-minute retry interval for missing evidence.
- A seven-day cache lifetime for successful evidence, reduced
  to six hours for development-enabled images.

Installed and available image evidence are cached independently.
Changing the available image digest does not invalidate a
matching installed proof.

Pending jobs are serviced during normal watcher activity.
These limits are not a guarantee of immediate resolution or
a replacement for registry rate limits. Additional manifest
and configuration requests consume registry resources.

The cache is not persisted. Restarting WUD requires evidence
to be resolved again.

### Display and API

Verified values appear alongside the configured image tag.
The original publisher version metadata is retained in the
image and update detail panels.

The optional `versionEvidence` property on container API
responses includes the configured channel and the installed
or available proof when present.

The browser receives a display-only
`wud:version-evidence-changed` event when an evidence job
completes and refreshes the container list.

When evidence cannot be verified, WUD retains its normal
metadata display. Missing evidence does not imply that an
image is unsafe, unchanged, or out of date.

---

## 6. Meaningful Update Classification

Enable `WUD_UPDATECLASSIFICATION_ENABLED=true` on the WUD service. Disabled by default.

Classification distinguishes identical platform images, application updates, dependency updates, combined updates, security updates, and unverified changes. Pending evidence is displayed separately.

Supported evidence includes immutable image identities, LinuxServer package inventories, publisher releases, SPDX attestations, and inherited base image layers. Selected Alpine package changes are assessed against OSV and the official Alpine security database.

Security evidence may be incomplete and does not establish that an image is free of vulnerabilities. Publisher signatures are not verified.

The container list and update drawer display available evidence. Existing tags, update detection, and automatic update actions remain unchanged.

Evidence resolution uses bounded caches, request budgets, deadlines, and a shared scheduler. Unsupported updates retain their original metadata. Image filesystem layers are not downloaded.
