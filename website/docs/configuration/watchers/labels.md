import { ConfigList, ConfigOption } from '@site/src/components/ConfigOption';
import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# Container & Workload Customization

WUD allows you to fine-tune monitoring behavior on a **per-workload basis** using metadata attached directly to your containers, pods, or jobs.

Regardless of your orchestrator, the property names and logic are **100% identical**:

| Orchestrator | Metadata Type | Canonical Key Format | Supported Aliases |
| :--- | :--- | :--- | :--- |
| 🐳 **Docker / Compose** | Container Labels | `wud.<property>` | — |
| 🐝 **Docker Swarm** | Service Labels (`deploy.labels`) | `getwud.app/<property>` | `wud.<property>`, `wud/<property>` |
| ☸️ **Kubernetes** | Workload Annotations | `getwud.app/<property>` | `wud/<property>`, `wud.getwud.io/<property>` |
| 🟢 **Nomad** | Task / Group / Job Meta | `getwud.app/<property>` | `wud.<property>`, `wud/<property>` |

:::info[Image Label Provenance (Docker & Podman)]
On Docker and Podman hosts, WUD only trusts sensitive control-plane labels set on the container by the operator. Sensitive labels baked into OCI images are automatically stripped — see [Image Label Provenance (Docker & Podman)](#image-label-provenance-docker--podman).
:::

---

## Multi-Container Targeting

In orchestrators that support multi-container workloads (such as Kubernetes Pods or Nomad Task Groups):

- **Workload-level default**: Set the property globally on the Deployment, StatefulSet, or Nomad Job/Group to apply to all containers.
- **Per-container override**: Suffix the property with `.<container_name>` (or `<task_name>`) to target a specific container:
  - Kubernetes: `getwud.app/tag.include.nginx: "^1\\.27"`
  - Nomad: `"getwud.app/tag.include.web" = "^1\\.27"` (or place directly inside the task's `meta {}` block)

---

## Available Properties

<ConfigList>
  <ConfigOption
    name="display.icon"
    required={false}
    type="string"
    defaultValue="mdi:docker"
    supported="Any Iconify icon (mdi, simple-icons, selfhst, logos, fa6, etc.) or image URL (HTTP/HTTPS/data:image/)">
    Custom display icon for the workload in the UI and integrations
  </ConfigOption>

  <ConfigOption
    name="display.name"
    required={false}
    type="string"
    defaultValue="Container or Task name"
    supported="Any string">
    Custom display name for the container in notifications and UI
  </ConfigOption>

  <ConfigOption
    name="image.name"
    required={false}
    type="string"
    defaultValue="The container's own image"
    supported="Image reference, optionally with registry and tag (e.g. `caddy`, `ghcr.io/org/app:1.2`)">
    Upstream (base) image to look up in the registry instead of the container's own image. For locally built images that are not pushed anywhere (see [Track the Upstream Image of a Locally Built Container](#10-track-the-upstream-image-of-a-locally-built-container))
  </ConfigOption>

  <ConfigOption
    name="image.upstream.oci"
    required={false}
    type="boolean"
    defaultValue="false"
    supported="Boolean (`true`, `false`)">
    Read the upstream (base) image from the OCI `org.opencontainers.image.base.name` annotation when `image.name` is not set (see [Using the OCI base image annotation](#using-the-oci-base-image-annotation))
  </ConfigOption>

  <ConfigOption
    name="link.changelog"
    required={false}
    type="string"
    supported="Static URL or JS string template (${major}, ${minor}, ${patch}, ${prerelease}, ${original}, ${transformed}, ${image.name})">
    Link or URL template pointing to container release notes or changelog
  </ConfigOption>

  <ConfigOption
    name="link.doc"
    required={false}
    type="string"
    supported="Static URL or JS string template (${major}, ${minor}, ${patch}, ${prerelease}, ${original}, ${transformed}, ${image.name})">
    Link or URL template pointing to container or application documentation (auto-discovered from OCI image labels or the official Docker Hub page when omitted; see [Automatic OCI & Legacy Image Label Discovery](#automatic-oci--legacy-image-label-discovery))
  </ConfigOption>

  <ConfigOption
    name="link.template"
    required={false}
    deprecated={true}
    type="string"
    supported="Static URL or JS string template (${major}, ${minor}, ${patch}, ${prerelease}, ${original}, ${transformed}, ${image.name})">
    Historical label pointing to container documentation (deprecated in favor of `link.doc` or `link.changelog`, maintained for backward compatibility)
  </ConfigOption>

  <ConfigOption
    name="link.upstream"
    required={false}
    type="string"
    supported="Static URL or JS string template (${major}, ${minor}, ${patch}, ${prerelease}, ${original}, ${transformed}, ${image.name})">
    Link or URL template pointing to the upstream source code repository, such as GitHub or GitLab (auto-discovered from OCI or legacy image labels when omitted; see [Automatic OCI & Legacy Image Label Discovery](#automatic-oci--legacy-image-label-discovery))
  </ConfigOption>

  <ConfigOption
    name="tag.exclude"
    required={false}
    type="regex"
    supported="Valid JavaScript RegExp (supports dynamic variables: ${major}, ${minor}, ${patch}, ${version}, ${flavor}, ${prerelease}, ${prefix}, ${raw}, ${original})">
    Regular expression matching image tags to ignore
  </ConfigOption>

  <ConfigOption
    name="tag.include"
    required={false}
    type="regex"
    supported="Valid JavaScript RegExp (supports dynamic variables: ${major}, ${minor}, ${patch}, ${version}, ${flavor}, ${prerelease}, ${prefix}, ${raw}, ${original})">
    Regular expression matching image tags to consider as update candidates
  </ConfigOption>

  <ConfigOption
    name="tag.transform"
    required={false}
    type="regex"
    supported="`$regex => $string` with capturing groups">
    Transform rule to extract clean semver versions from non-standard tags
  </ConfigOption>

  <ConfigOption
    name="trigger.<type>.<name>.enabled"
    type="boolean"
    required={false}
    supported="Boolean (`true`, `false`)">
    Enable or disable a specific trigger instance for this container (takes precedence over trigger type, include/exclude lists, and default settings)
  </ConfigOption>

  <ConfigOption
    name="trigger.<type>.enabled"
    type="boolean"
    required={false}
    supported="Boolean (`true`, `false`)">
    Enable or disable all triggers of a specific provider type for this container (takes precedence over include/exclude lists and default settings)
  </ConfigOption>

  <ConfigOption
    name="trigger.exclude"
    type="list"
    required={false}
    supported="`trigger1,trigger2:threshold`">
    List of triggers to exclude for this container
  </ConfigOption>

  <ConfigOption
    name="trigger.include"
    type="list"
    required={false}
    supported="`trigger1,trigger2:threshold`">
    List of triggers to include for this container
  </ConfigOption>

  <ConfigOption
    name="version.source"
    type="string"
    required={false}
    defaultValue="Unset"
    supported="label:<key>, env:<key> or tag:semver">
    Choose an [image version source](#image-version-source) for the current image and update candidate
  </ConfigOption>

  <ConfigOption
    name="watch"
    required={false}
    type="boolean"
    defaultValue="true"
    supported="Boolean (`true`, `false`)">
    Enable or disable monitoring for this container / workload
  </ConfigOption>

  <ConfigOption
    name="watch.delay"
    required={false}
    type="string"
    supported="Duration string (e.g. `0s`, `30s`, `10m`, `24h`, `3d`, `1w`)">
    Cool-down period before considering an update available for this container (can also be specified as `tag.delay`). Setting `watch.delay` on a workload overrides watcher-level `DELAYPATCH`, `DELAYMINOR`, and `DELAYMAJOR` defaults unless specific per-kind labels are also set on the workload.
  </ConfigOption>

  <ConfigOption
    name="watch.delay.from"
    required={false}
    type="string"
    defaultValue="created"
    supported="`created`, `detected`">
    Start of the cool-down period: the creation date of the new image (`created`) or the first time WUD detected the update (`detected`). Applies to `watch.delay`, `watch.delay.patch`, `watch.delay.minor`, and `watch.delay.major`.
  </ConfigOption>

  <ConfigOption
    name="watch.delay.major"
    required={false}
    type="string"
    supported="Duration string (e.g. `0s`, `24h`, `7d`, `14d`)">
    Cool-down period specifically for SemVer **major** updates (falls back to `watch.delay` when unset; use `0s` to explicitly disable cool-down)
  </ConfigOption>

  <ConfigOption
    name="watch.delay.minor"
    required={false}
    type="string"
    supported="Duration string (e.g. `0s`, `12h`, `3d`, `1w`)">
    Cool-down period specifically for SemVer **minor** updates (falls back to `watch.delay` when unset; use `0s` to explicitly disable cool-down)
  </ConfigOption>

  <ConfigOption
    name="watch.delay.patch"
    required={false}
    type="string"
    supported="Duration string (e.g. `0s`, `6h`, `1d`)">
    Cool-down period specifically for SemVer **patch** updates (falls back to `watch.delay` when unset; use `0s` to explicitly disable cool-down)
  </ConfigOption>

  <ConfigOption
    name="watch.delay.strategy"
    required={false}
    type="string"
    defaultValue="latest"
    supported="`latest`, `matured`">
    Cool-down candidate selection strategy. `latest` (default) only considers the newest candidate tag; `matured` selects the newest candidate tag whose cool-down has already elapsed (falling back to the newest tag in cool-down if none have matured). Only applies to tag-based updates; floating digest-only tags are not affected.
  </ConfigOption>

  <ConfigOption
    name="watch.digest"
    required={false}
    type="boolean"
    defaultValue="false"
    supported="Boolean (`true`, `false`)">
    Track digest changes on registry for mutable tags (e.g. `latest`)
  </ConfigOption>

  <ConfigOption
    name="stack"
    required={false}
    type="string"
    supported="Any string">
    Custom stack or project name for grouping (defaults to Compose project, K8s namespace, or Nomad namespace)
  </ConfigOption>
</ConfigList>

---

## Image Version Source

If a publisher uses a moving tag such as `stable` and builds the image with `ENV APP_VERSION=2.4.1`, set `wud.version.source` on the watched service to read that version.

```yaml title="compose.yaml"
services:
  web:
    image: example/web:stable
    labels:
      wud.watch.digest: "true"
      wud.version.source: "env:APP_VERSION"
```

For an image built with `LABEL com.example.version="2.4.1"`, use `wud.version.source: "label:com.example.version"` instead. Choose only public version fields. WUD can expose the value through its API and notifications. Runtime environment variables and container label overrides never supply the version.

If the publisher also tags each release with its version, try [SemVer tag aliases](#semver-tag-aliases). WUD applies the selected source independently to the current image (`image.version`) and the update candidate (`result.version`). The selector does not enable [digest watching](#5-enable-digest-watching) or change `updateAvailable`. A digest change still counts as an update even if both versions are equal.

Omit the selector to keep the watcher's usual version discovery. An explicit selector takes precedence over `org.opencontainers.image.version` and other defaults. If the selector is blank, invalid or cannot resolve a version, WUD leaves that version unset without falling back to another source.

| Watcher | Where to set the selector | How WUD identifies the current image |
| :--- | :--- | :--- |
| Docker / Compose | Container label `wud.version.source` | Inspects the image by immutable ID for labels and environment variables. Tag aliases require a verified digest. [Image label provenance](#image-label-provenance-docker--podman) applies. |
| Kubernetes | Workload annotation `getwud.app/version.source.web` for container `web` | Requires a pullable digest from the requested repository in the Pod's `imageID`. |
| Nomad | Task `meta` key `getwud.app/version.source` | Requires a digest pinned in the task image reference. |
| Docker Swarm | Service label `getwud.app/version.source` under `deploy.labels` | Requires a digest pinned in the service image reference. |

Kubernetes, Nomad and Swarm require [digest watching](#5-enable-digest-watching) to resolve the current version. For pinned SemVer images, set `getwud.app/watch.digest: "true"` on the Kubernetes workload or `"getwud.app/watch.digest" = "true"` in Nomad job or group metadata. This applies across the workload. These watchers can ignore a container or task suffix on `watch.digest` during the registry check.

### SemVer tag aliases

Set `wud.version.source: "tag:semver"` in the Compose example above. If the current digest matches `v2.4.1` and the new `stable` digest matches `2.4.2`, WUD reports `2.4.1` and `2.4.2` while continuing to watch `stable`. The current version requires digest watching.

The tag must point to the same verified platform manifest or, on Docker, the same verified multi-platform index with a unique platform match. WUD does not fetch other indexes to compare their contents. Kubernetes, Nomad and Swarm require direct single-platform manifests.

- Each uncached scan starts on page one, bypasses the normal tag cache and ignores `tag.include`, `tag.exclude` and `tag.transform`. These rules still control update selection.
- The full tag list must fit in two requests, or one if `MAXPAGES=1`. WUD checks all spellings of the six highest distinct stable versions in SemVer order. Only `X.Y.Z` and `vX.Y.Z` qualify. Leading zeros, partial versions, prereleases, build metadata and variant suffixes are excluded.
- WUD makes at most 12 manifest `HEAD` requests with no retries, extra manifest `GET` requests or external release lookups. An incomplete scan or HTTP 429 leaves the lookup unresolved.
- Each digest must match exactly one version **within those six**. `2.4.1` and `v2.4.1` count as one. Multiple distinct matches or no match in that window leave the affected version unset. Older tags cannot supply a version or make a match ambiguous.

WUD caches matches in memory for 6 hours and misses for 30 minutes. A longer registry `Retry-After` takes precedence.

### Platform and registry checks

For `label:<key>` and `env:<key>`, WUD verifies the SHA-256 digests of the manifest and image configuration. Docker can resolve a multi-platform candidate if exactly one entry matches the image's operating system, architecture and variant. Kubernetes, Nomad and Swarm require a direct single-platform manifest for each version. A cluster's default architecture cannot identify the running platform. For an index, these watchers still check for updates and can read the creation date, but leave the corresponding version unset.

After the usual manifest lookup, an uncached candidate needs one configuration request, plus one child manifest request for an index. A distinct, pinned current image on Kubernetes, Nomad or Swarm can require one more configuration request. WUD reuses a verified version for the same source, registry, repository, platform and digest. A missing key or failed lookup can be retried on later scans even if WUD already has the creation date.

### Label and environment variable rules

- The selector is case-sensitive and at most 128 characters, including the prefix. Use `env:<key>` with a key matching `[A-Za-z_][A-Za-z0-9_]*` or `label:<key>` with a key matching `[A-Za-z0-9_][A-Za-z0-9_.-]*`.
- The value must be a single version of up to 64 characters with two to four numeric parts, optionally prefixed by `v`. Prerelease and build suffixes can contain letters and digits separated by dots or hyphens, as in `v2.4.1-rc.1+build.7`.
- A missing key, duplicate environment entry, invalid value or unverified image leaves the affected version unset.

---

## Image Label Provenance (Docker & Podman)

Docker Engine (and Podman's Docker-compatible API) automatically merges `LABEL` directives baked into an OCI image into the container's runtime labels (`Config.Labels`). To prevent untrusted or compromised container images from injecting WUD configuration, overriding watch or trigger policies, or defining update hooks, WUD enforces **image label provenance** on all Docker-watched containers.

### Stripped vs. Preserved Labels

When inspecting a container, WUD inspects its immutable image ID (`sha256:...`) and strips any **sensitive** label whose key and value are inherited from the image.

- **Protected prefixes (matched case-insensitively)**:
  - `wud.*` (watch rules, tag filters, links, display settings, rollback settings, hooks, compose overrides)
  - `getwud.app/*`, `wud/*`, `wud.getwud.io/*` (alternative WUD label namespaces)
  - `trigger.*` (unprefixed trigger overrides)
  - `com.docker.compose.*` (Docker Compose project, service, and file metadata)
  - `com.hashicorp.nomad.*` (Nomad allocation and task metadata)
  - Custom operator-configured trigger label keys (such as `COMPOSEFILELABEL` on the Docker Compose trigger, or `ALLOCLABEL` and `TASKLABEL` on the Nomad trigger)
- **Preserved labels**:
  - Standard non-sensitive OCI image annotations (such as `org.opencontainers.image.version` and `org.opencontainers.image.base.name`) are always preserved.
  - Operator-supplied container labels that are not present on the image, or whose value differs from the image's baked-in label, are preserved.
  - Non-Docker watchers (Docker Swarm, Kubernetes, Nomad) read orchestrator specs, annotations, or task metadata directly without OCI image label merging and are unaffected.

### Fail-Closed Behavior

If WUD cannot inspect the container's image (for example because the image metadata is unavailable or the inspect request fails), WUD **fails closed**: it strips **all** sensitive labels for that container rather than trusting unverified labels, and logs a warning.

### Docker Engine API Limitation (Identical `key=value` Pairs)

Docker Engine only exposes a single merged `Config.Labels` dictionary on containers and does not indicate whether an identical `key=value` pair came from the image's `LABEL` instruction or from the operator's `--label` / Compose `labels:` configuration.

| Scenario | Image `LABEL` | Operator Container Label | Effective Result |
| :--- | :--- | :--- | :--- |
| Image-baked control label | `wud.hook.1.command=...` | *(none)* | **Stripped** — ignored by WUD. |
| Operator overrides image value | `wud.watch=true` | `wud.watch=false` | **Preserved** (`false !== true`). |
| Identical key and value (`watch=true`) | `wud.watch=true` | `wud.watch=true` | **Stripped** (indistinguishable via Docker API). Use `WUD_WATCHER_{watcher_name}_INCLUDE` to opt in. |
| Identical key and value (`watch=false`) | `wud.watch=false` | `wud.watch=false` | **Stripped** (indistinguishable via Docker API). Use `WUD_WATCHER_{watcher_name}_EXCLUDE` to opt out. |
| Standard OCI metadata | `org.opencontainers.image.version=1.2.3` | `wud.watch=true` | **Both preserved.** |

:::tip[Workaround for Images Baking `wud.watch`]
If a third-party image already bakes `wud.watch=true` or `wud.watch=false` and matches the same value you intended to set on the container, configure [`WUD_WATCHER_{watcher_name}_INCLUDE` or `WUD_WATCHER_{watcher_name}_EXCLUDE`](README.md#container-filtering--precedence-rules) (for example matching the container name) instead of relying on the duplicate label.
:::

### Container Recreation

When the [Docker](../triggers/docker/README.md) or [Docker Compose](../triggers/docker-compose/README.md) trigger recreates a container with a newly pulled image, WUD strips all sensitive labels from the new image before applying operator container overrides. Sensitive labels baked into a newer image release are never inherited or promoted into container-level overrides.

---

## Practical Examples

### 1. Opt-in Monitoring (Monitor Only Selected Workloads)

When `WATCHBYDEFAULT=false` is configured on the watcher, workloads are ignored unless explicitly marked with `watch=true`:

:::tip[Precedence Rules]
For a detailed guide on how `wud.watch` takes precedence over watcher-level `INCLUDE` and `EXCLUDE` filters, see [Container Filtering & Precedence Rules](README.md#container-filtering--precedence-rules).
:::

<Tabs groupId="orchestrator">
<TabItem value="docker" label="🐳 Docker">

```yaml title="compose.yaml"
services:
  mariadb:
    image: mariadb:10.4.5
    labels:
      - wud.watch=true
```

```bash title="Docker CLI"
docker run -d --name mariadb --label wud.watch=true mariadb:10.4.5
```

</TabItem>
<TabItem value="kubernetes" label="☸️ Kubernetes">

```yaml title="deployment.yaml"
apiVersion: apps/v1
kind: Deployment
metadata:
  name: mariadb
  namespace: default
  annotations:
    getwud.app/watch: "true"
spec:
  replicas: 1
  template:
    spec:
      containers:
        - name: mariadb
          image: mariadb:10.4.5
```

</TabItem>
<TabItem value="nomad" label="🟢 Nomad">

```hcl title="job.nomad.hcl"
job "mariadb" {
  meta {
    "getwud.app/watch" = "true"
  }
  group "db" {
    task "server" {
      driver = "docker"
      config {
        image = "mariadb:10.4.5"
      }
    }
  }
}
```

</TabItem>
<TabItem value="swarm" label="🐝 Docker Swarm">

```yaml title="stack.yaml"
version: '3.8'

services:
  mariadb:
    image: mariadb:10.4.5
    deploy:
      labels:
        - getwud.app/watch=true
```

</TabItem>
</Tabs>

---

### 2. Exclude Specific Workloads

When `WATCHBYDEFAULT=true` (the default), exclude specific workloads by setting `watch=false`:

<Tabs groupId="orchestrator">
<TabItem value="docker" label="🐳 Docker">

```yaml title="compose.yaml"
services:
  legacy_app:
    image: myapp:1.0.0
    labels:
      - wud.watch=false
```

</TabItem>
<TabItem value="kubernetes" label="☸️ Kubernetes">

```yaml title="deployment.yaml"
apiVersion: apps/v1
kind: Deployment
metadata:
  name: legacy-app
  annotations:
    getwud.app/watch: "false"
spec:
  template:
    spec:
      containers:
        - name: app
          image: myapp:1.0.0
```

</TabItem>
<TabItem value="nomad" label="🟢 Nomad">

```hcl title="job.nomad.hcl"
job "legacy-app" {
  meta {
    "getwud.app/watch" = "false"
  }
  group "app" {
    task "server" {
      driver = "docker"
      config {
        image = "myapp:1.0.0"
      }
    }
  }
}
```

</TabItem>
<TabItem value="swarm" label="🐝 Docker Swarm">

```yaml title="stack.yaml"
version: '3.8'

services:
  legacy_app:
    image: myapp:1.0.0
    deploy:
      labels:
        - getwud.app/watch=false
```

</TabItem>
</Tabs>

---

### 3. Filter Tags with Regular Expressions

Filter which tags are considered valid candidates for updates by specifying inclusion or exclusion regex patterns.

For example, to monitor only standard `x.y.z` 3-part semver tags (ignoring `alpine`, `beta`, `rc`):

<Tabs groupId="orchestrator">
<TabItem value="docker" label="🐳 Docker">

```yaml title="compose.yaml"
services:
  mariadb:
    image: mariadb:10.4.5
    labels:
      - wud.tag.include=^\d+\.\d+\.\d+$
```

</TabItem>
<TabItem value="kubernetes" label="☸️ Kubernetes">

```yaml title="deployment.yaml"
metadata:
  annotations:
    getwud.app/tag.include: "^\\d+\\.\\d+\\.\\d+$"
```

</TabItem>
<TabItem value="nomad" label="🟢 Nomad">

```hcl title="job.nomad.hcl"
job "mariadb" {
  meta {
    "getwud.app/tag.include" = "^\\d+\\.\\d+\\.\\d+$"
  }
}
```

</TabItem>
<TabItem value="swarm" label="🐝 Docker Swarm">

```yaml title="stack.yaml"
version: '3.8'

services:
  mariadb:
    image: mariadb:10.4.5
    deploy:
      labels:
        - getwud.app/tag.include=^\d+\.\d+\.\d+$
```

</TabItem>
</Tabs>

#### Dynamic SemVer Variable Interpolation

When configuring `tag.include` or `tag.exclude`, you can dynamically interpolate variables based on the current container's image tag. This allows you to pin updates to the same major version, minor track, or OS flavor automatically without having to update the regex when bumping versions.

##### Supported Variables

| Variable | Description | Example (for `v1.2.3-alpine3.20`) |
| :--- | :--- | :--- |
| `${major}` | Major version number | `1` |
| `${minor}` | Minor version number | `2` |
| `${patch}` | Patch version number | `3` |
| `${version}` | Full SemVer version (`${major}.${minor}.${patch}`) | `1.2.3` |
| `${flavor}` | Operating system or distribution flavor | `alpine3.20` |
| `${prerelease}` | Prerelease identifier (e.g. `rc.1`, `beta1`) | `""` |
| `${prefix}` | Tag prefix (e.g. `v`, `release-`) | `v` |
| `${raw}` / `${original}` | Original, untouched image tag value | `v1.2.3-alpine3.20` |

:::warning[Non-SemVer Image Tags]
If the container's tag is **not** a valid SemVer (e.g. `latest`, `stable`) and a SemVer variable (`${major}`, `${minor}`, `${patch}`, `${version}`) is referenced, WUD replaces the variable with `(?!)` (a negative lookahead that never matches any tag) and logs a warning. This safely prevents unwanted or uncontrolled updates on non-SemVer containers.
:::

:::tip[Docker Compose `$$` Escaping]
In Docker Compose files, Docker Compose uses `$` for its own environment variable interpolation. To prevent Compose from evaluating WUD variables locally at startup, escape the dollar sign with a double dollar sign `$$`:

```yaml
labels:
  - wud.tag.include=^$${major}\.$${minor}\.\d+$$
```

:::

##### Recipes

<Tabs groupId="orchestrator">
<TabItem value="docker" label="🐳 Docker">

```yaml title="compose.yaml"
services:
  # 1. Pin to same minor version track (patch updates only)
  postgres:
    image: postgres:16.2-alpine3.20
    labels:
      - wud.tag.include=^$${major}\.$${minor}\.\d+-$${flavor}$$

  # 2. Pin to same major version track
  redis:
    image: redis:7.2.4-alpine
    labels:
      - wud.tag.include=^$${major}\.\d+\.\d+-$${flavor}$$

  # 3. Preserve tag prefix (e.g. v2.4.x)
  traefik:
    image: traefik:v2.10.7
    labels:
      - wud.tag.include=^$${prefix}$${major}\.$${minor}\.\d+$$

  # 4. Exclude current running tag
  app:
    image: myapp:1.2.3
    labels:
      - wud.tag.exclude=^$${raw}$$
```

</TabItem>
<TabItem value="kubernetes" label="☸️ Kubernetes">

```yaml title="deployment.yaml"
apiVersion: apps/v1
kind: Deployment
metadata:
  name: postgres
  annotations:
    # Pin to same minor track with flavor
    getwud.app/tag.include: "^${major}\\.${minor}\\.\\d+-${flavor}$"
spec:
  template:
    spec:
      containers:
        - name: postgres
          image: postgres:16.2-alpine3.20
```

</TabItem>
<TabItem value="nomad" label="🟢 Nomad">

```hcl title="job.nomad.hcl"
job "postgres" {
  group "db" {
    task "server" {
      driver = "docker"
      config {
        image = "postgres:16.2-alpine3.20"
      }
      meta {
        # Pin to same minor track with flavor
        "getwud.app/tag.include" = "^${major}\\.${minor}\\.\\d+-${flavor}$"
      }
    }
  }
}
```

</TabItem>
<TabItem value="swarm" label="🐝 Docker Swarm">

```yaml title="stack.yaml"
version: '3.8'

services:
  postgres:
    image: postgres:16.2-alpine3.20
    deploy:
      labels:
        # Pin to same minor track with flavor
        - getwud.app/tag.include=^${major}\.${minor}\.\d+-${flavor}$
```

</TabItem>
</Tabs>

---

### 4. Transform Non-Standard Tags Before Semver Analysis

In certain cases, image tags include metadata suffixes (such as commit hashes or build numbers) like `1.0.0-99-7b368146`.

By default, the trailing SHA-1 hash (`-7b368146`) interferes with comparison, even though `1.0.0-99` represents a valid semver version.

#### Syntax

```text
$valid_regex_with_capturing_groups => $valid_string_with_placeholders
```

Capturing groups are referenced using `$1`, `$2`, etc.

<Tabs groupId="orchestrator">
<TabItem value="docker" label="🐳 Docker">

```yaml title="compose.yaml"
services:
  searx:
    image: searx/searx:1.0.0-269-7b368146
    labels:
      - wud.tag.include=^\d+\.\d+\.\d+-\d+-.*$
      - wud.tag.transform=^(\d+\.\d+\.\d+-\d+)-.*$ => $1
```

</TabItem>
<TabItem value="kubernetes" label="☸️ Kubernetes">

```yaml title="deployment.yaml"
metadata:
  annotations:
    getwud.app/tag.include: "^\\d+\\.\\d+\\.\\d+-\\d+-.*$"
    getwud.app/tag.transform: "^(\\d+\\.\\d+\\.\\d+-\\d+)-.*$ => $1"
```

</TabItem>
<TabItem value="nomad" label="🟢 Nomad">

```hcl title="job.nomad.hcl"
job "searx" {
  meta {
    "getwud.app/tag.include"   = "^\\d+\\.\\d+\\.\\d+-\\d+-.*$"
    "getwud.app/tag.transform" = "^(\\d+\\.\\d+\\.\\d+-\\d+)-.*$ => $1"
  }
}
```

</TabItem>
<TabItem value="swarm" label="🐝 Docker Swarm">

```yaml title="stack.yaml"
version: '3.8'

services:
  searx:
    image: searx/searx:1.0.0-269-7b368146
    deploy:
      labels:
        - getwud.app/tag.include=^\d+\.\d+\.\d+-\d+-.*$
        - getwud.app/tag.transform=^(\d+\.\d+\.\d+-\d+)-.*$ => $1
```

</TabItem>
</Tabs>

---

### 5. Enable Digest Watching

In addition to semver tag tracking, you can track whether the remote image digest for a mutable tag (such as `latest`, `10`, or `stable`) has changed on the registry:

<Tabs groupId="orchestrator">
<TabItem value="docker" label="🐳 Docker">

```yaml title="compose.yaml"
services:
  redis:
    image: redis:alpine
    labels:
      - wud.watch.digest=true
```

</TabItem>
<TabItem value="kubernetes" label="☸️ Kubernetes">

```yaml title="deployment.yaml"
metadata:
  annotations:
    getwud.app/watch.digest: "true"
```

</TabItem>
<TabItem value="nomad" label="🟢 Nomad">

```hcl title="job.nomad.hcl"
job "redis" {
  meta {
    "getwud.app/watch.digest" = "true"
  }
}
```

</TabItem>
<TabItem value="swarm" label="🐝 Docker Swarm">

```yaml title="stack.yaml"
version: '3.8'

services:
  redis:
    image: redis:alpine
    deploy:
      labels:
        - getwud.app/watch.digest=true
```

</TabItem>
</Tabs>

---

### 6. Container Links & Rich Metadata (Changelog, Documentation, Upstream Source)

WUD provides dedicated labels to attach rich metadata links to your containers and workloads. These links appear as one-click action buttons in the Web UI (both in the containers table and in the container detail drawer) and are passed to all notification triggers (Discord, Telegram, Slack, Webhooks, etc.):

- **Documentation (`link.doc`)**: Link or URL template pointing to application documentation or guides.
- **Changelog (`link.changelog`)**: Link or URL template pointing to release notes or changelog entries.
- **Upstream Source (`link.upstream`)**: Link or URL template pointing to the upstream source code repository (e.g. GitHub, GitLab, Codeberg).

#### Dynamic Template Variables & Static URLs

All three labels (`link.doc`, `link.changelog`, and `link.upstream`), as well as the historical `link.template`, support static URLs or dynamic string template variables evaluated against the container update data:

- `${major}`: Major version number (e.g. `16`, or `26` for CalVer)
- `${minor}`: Minor version number (e.g. `2`, or `04` preserving leading zeros for CalVer)
- `${patch}`: Patch version number (e.g. `0`)
- `${version}`: Full semver version string (`${major}.${minor}.${patch}`)
- `${prerelease}`: Prerelease identifier (e.g. `beta.1`)
- `${original}` / `${raw}`: The original unparsed tag value (e.g. `10.6.4-alpine`)
- `${transformed}`: The tag after applying `tag.transform` rules
- `${image.name}`: Monitored container image name (e.g. `mariadb` or `searx/searx`)

##### CalVer & Leading Zeros Support

For CalVer or date-based versioning schemes (e.g. `26.04.5.1.1` or `2024.01.02`), WUD preserves original leading zeros in version placeholders:

- A tag like `26.04.5.1.1` resolves `${major}` to `26` and `${minor}` to `04` (instead of dropping `0` to `4`).

##### String Padding Modifiers (`.padStart` / `.padEnd`)

Link templates also support secure, bounded `.padStart(len[, 'fill'])` and `.padEnd(len[, 'fill'])` modifier methods:

- `${minor.padStart(2, '0')}`: Pads the minor version with leading zeros to ensure a minimum length of 2 (e.g. `4` becomes `04`).
- `${minor.padEnd(2, '0')}`: Pads with trailing zeros (e.g. `4` becomes `40`).

#### Automatic OCI & Legacy Image Label Discovery

Even without adding any `wud.link.*` labels, WUD automatically discovers upstream repository and documentation links from standard OCI and legacy Label Schema annotations embedded in your container images. Discovery reads labels already available from local container or workload metadata and requires **zero extra registry API calls**.

- **Upstream Source (`upstreamUrl`)** precedence:
  1. Explicit WUD label (`wud.link.upstream`, `getwud.app/link.upstream`, `wud/link.upstream`, or `wud.getwud.io/link.upstream`).
  2. `org.opencontainers.image.source` (trailing `.git` suffix automatically stripped).
  3. `org.label-schema.vcs-url` (trailing `.git` suffix automatically stripped).
- **Documentation (`documentationUrl`)** precedence:
  1. Explicit WUD label (`wud.link.doc` or legacy `wud.link.template`, including orchestrator aliases).
  2. `org.opencontainers.image.documentation`.
  3. `org.opencontainers.image.url`, only when it points to a different URL than the resolved `upstreamUrl` (trailing slashes are normalized during deduplication).
  4. Official Docker Hub overview page (`https://hub.docker.com/_/<image_name>`) for official library images.

:::note[Watcher Behavior]

- **Docker**: Container inspection automatically inherits labels embedded in the image (`org.opencontainers.image.*`, `org.label-schema.vcs-url`), so OCI link discovery works out of the box with zero extra registry calls.
- **Docker Swarm, Kubernetes, and Nomad**: WUD inspects labels, annotations, or `meta` blocks already present on the service, workload, or task without making extra registry calls to fetch remote image configs. If those include OCI/legacy keys they are resolved automatically; otherwise set explicit `getwud.app/link.*` annotations or labels.

:::

:::info[URL Sanitization & Security]

All links auto-discovered from OCI or legacy image labels are strictly validated:

- Only `http://` and `https://` URLs with a valid hostname are accepted.
- Non-HTTP(S) schemes (such as `ssh://`, `git://`, `javascript:`, or `data:`), embedded credentials (`user:pass@host`), and control characters are ignored.
- OCI and legacy image label values are never evaluated as link templates (`${...}` expressions are not interpolated).
- If an explicit `wud.link.*` label is configured with an invalid URL, WUD logs a warning and leaves that field unset instead of silently falling back to an OCI label.

:::

#### Automatic Official Docker Hub Detection

For official Docker Hub images (e.g. `postgres`, `redis`, `nginx`, `alpine` or `library/postgres`), WUD automatically detects their official status (`isOfficial = true`).

When no custom documentation label or distinct OCI documentation/project URL is present, WUD automatically sets `documentationUrl` to the official Docker Hub overview page (`https://hub.docker.com/_/<image_name>`).

:::warning[Deprecation Notice: wud.link.template]
The label `wud.link.template` (and its orchestrator aliases `getwud.app/link.template`) is **deprecated** in favor of `wud.link.doc` (for documentation) and `wud.link.changelog` (for version-specific release notes).

**Migration Path:**

- If your template points to version changelogs or release notes, rename it to `wud.link.changelog` (or `getwud.app/link.changelog`).
- If your template points to general documentation or upstream repositories, migrate to `wud.link.doc` or `wud.link.upstream`.

For backward compatibility, WUD will continue to respect `link.template` as a fallback for `documentationUrl` when `link.doc` is not defined.
:::

#### Multi-Orchestrator Configuration

<Tabs groupId="orchestrator">
<TabItem value="docker" label="🐳 Docker">

```yaml title="compose.yaml"
services:
  mariadb:
    image: mariadb:10.6.4
    labels:
      - wud.link.doc=https://mariadb.org/documentation/
      - wud.link.changelog=https://mariadb.com/kb/en/mariadb-${major}${minor}${patch}-changelog
      - wud.link.upstream=https://github.com/MariaDB/server
```

</TabItem>
<TabItem value="kubernetes" label="☸️ Kubernetes">

```yaml title="deployment.yaml"
metadata:
  annotations:
    getwud.app/link.doc: "https://mariadb.org/documentation/"
    getwud.app/link.changelog: "https://mariadb.com/kb/en/mariadb-${major}${minor}${patch}-changelog"
    getwud.app/link.upstream: "https://github.com/MariaDB/server"
```

</TabItem>
<TabItem value="nomad" label="🟢 Nomad">

```hcl title="job.nomad.hcl"
job "mariadb" {
  meta {
    "getwud.app/link.doc"       = "https://mariadb.org/documentation/"
    "getwud.app/link.changelog" = "https://mariadb.com/kb/en/mariadb-${major}${minor}${patch}-changelog"
    "getwud.app/link.upstream"  = "https://github.com/MariaDB/server"
  }
}
```

</TabItem>
<TabItem value="swarm" label="🐝 Docker Swarm">

```yaml title="stack.yaml"
version: '3.8'

services:
  mariadb:
    image: mariadb:10.6.4
    deploy:
      labels:
        - getwud.app/link.doc=https://mariadb.org/documentation/
        - getwud.app/link.changelog=https://mariadb.com/kb/en/mariadb-${major}${minor}${patch}-changelog
        - getwud.app/link.upstream=https://github.com/MariaDB/server
```

</TabItem>
</Tabs>

---

### 7. Customize Display Name & Icon

Customize how workloads appear in the WUD Web UI and smart home integrations (e.g. Home Assistant):

#### Supported Icons

WUD supports the full [Iconify](https://icon-sets.iconify.design/) catalog (over 150,000+ open-source icons across 150+ collections) using the standard `collection:icon-name` format, as well as arbitrary image URLs:

- `mdi:` for [Material Design Icons](https://icon-sets.iconify.design/mdi/) (`mdi:database`, `mdi:docker`)
- `simple-icons:` (or `si:`) for [Simple Icons](https://icon-sets.iconify.design/simple-icons/) (`simple-icons:mysql`, `si:mariadb`)
- `selfhst:` (or `sh:`) for [Selfh.st Icons](https://icon-sets.iconify.design/selfhst/) (`selfhst:authentik`, `selfhst:jellyfin`)
- `logos:` for [SVG Logos](https://icon-sets.iconify.design/logos/) (`logos:redis`, `logos:postgresql`)
- `fa6-solid:`, `fa6-regular:`, `fa6-brands:` for [Font Awesome](https://icon-sets.iconify.design/fa6-solid/) (`fa6-brands:github`, `fa:heart`)
- `http://` or `https://` for external image URLs (`https://example.com/icon.png`)
- `data:image/` for embedded base64/inline image data URIs (`data:image/png;base64,...`)

<Tabs groupId="orchestrator">
<TabItem value="docker" label="🐳 Docker">

```yaml title="compose.yaml"
services:
  mariadb:
    image: mariadb:10.6.4
    labels:
      - wud.display.name=Production MariaDB
      - wud.display.icon=si:mariadb
```

</TabItem>
<TabItem value="kubernetes" label="☸️ Kubernetes">

```yaml title="deployment.yaml"
metadata:
  annotations:
    getwud.app/display.name: "Production MariaDB"
    getwud.app/display.icon: "si:mariadb"
```

</TabItem>
<TabItem value="nomad" label="🟢 Nomad">

```hcl title="job.nomad.hcl"
job "mariadb" {
  meta {
    "getwud.app/display.name" = "Production MariaDB"
    "getwud.app/display.icon" = "si:mariadb"
  }
}
```

</TabItem>
<TabItem value="swarm" label="🐝 Docker Swarm">

```yaml title="stack.yaml"
version: '3.8'

services:
  mariadb:
    image: mariadb:10.6.4
    deploy:
      labels:
        - getwud.app/display.name=Production MariaDB
        - getwud.app/display.icon=si:mariadb
```

</TabItem>
</Tabs>

---

### 8. Assign Specific Triggers & Thresholds

Route notifications or auto-updates for a specific container to designated triggers:

#### Threshold Levels

- `all`: Triggers on all updates (semver & digest).
- `major`: Triggers on `major`, `minor`, or `patch` updates.
- `minor`: Triggers only on `minor` or `patch` updates.
- `patch`: Triggers only on `patch` updates.

<Tabs groupId="orchestrator">
<TabItem value="docker" label="🐳 Docker">

```yaml title="compose.yaml"
services:
  web_app:
    image: web_app:1.2.0
    labels:
      - wud.trigger.include=smtp.gmail,dockercompose.local:minor
```

</TabItem>
<TabItem value="kubernetes" label="☸️ Kubernetes">

```yaml title="deployment.yaml"
metadata:
  annotations:
    getwud.app/trigger.include: "smtp.gmail,webhook.prod:minor"
```

</TabItem>
<TabItem value="nomad" label="🟢 Nomad">

```hcl title="job.nomad.hcl"
job "web-app" {
  meta {
    "getwud.app/trigger.include" = "smtp.gmail,webhook.prod:minor"
  }
}
```

</TabItem>
<TabItem value="swarm" label="🐝 Docker Swarm">

```yaml title="stack.yaml"
version: '3.8'

services:
  web_app:
    image: web_app:1.2.0
    deploy:
      labels:
        - getwud.app/trigger.include=smtp.gmail,webhook.prod:minor
```

</TabItem>
</Tabs>

---

### 9. Configure Cool-Down Period Before Update Trigger

To prevent updating to fresh upstream releases immediately (e.g. to wait for hotfixes or community feedback), set a cool-down delay:

<Tabs groupId="orchestrator">
<TabItem value="docker" label="🐳 Docker">

```yaml title="compose.yaml"
services:
  web_app:
    image: web_app:1.2.0
    labels:
      - wud.watch.delay=3d
```

</TabItem>
<TabItem value="kubernetes" label="☸️ Kubernetes">

```yaml title="deployment.yaml"
metadata:
  annotations:
    getwud.app/watch.delay: "3d"
```

</TabItem>
<TabItem value="nomad" label="🟢 Nomad">

```hcl title="job.nomad.hcl"
job "web-app" {
  meta {
    "getwud.app/watch.delay" = "3d"
  }
}
```

</TabItem>
<TabItem value="swarm" label="🐝 Docker Swarm">

```yaml title="stack.yaml"
version: '3.8'

services:
  web_app:
    image: web_app:1.2.0
    deploy:
      labels:
        - getwud.app/watch.delay=3d
```

</TabItem>
</Tabs>

By default the cool-down starts at the creation date of the new image. That date is set by whoever builds the image (reproducible builds often set it to the commit date), so a freshly pushed image can look old, and images without a creation date are not held at all. With the Docker and Swarm watchers, `wud.watch.delay.from=detected` (or `WUD_WATCHER_{watcher_name}_DELAYFROM=detected` on a Docker watcher) starts the cool-down when WUD first sees the update instead; a new digest or tag restarts it:

```yaml title="compose.yaml"
services:
  web_app:
    image: web_app:1.2.0
    labels:
      - wud.watch.delay=7d
      - wud.watch.delay.from=detected
```

The detection time is kept in the store per container. A failed registry check does not reset it, but a container recreated with a new id (for example after editing its compose file) starts a new cool-down. Results stored before the upgrade that added this option count as detected at their last check. One-shot runs have no store and use the creation date. An unknown value is ignored with a warning.

When an image publishes releases frequently (for example daily releases with a 7-day cool-down), the default `latest` strategy can keep a container perpetually in cool-down because each new tag replaces the previous one before it matures. Set `wud.watch.delay.strategy=matured` (or `WUD_WATCHER_{watcher_name}_DELAYSTRATEGY=matured`, `getwud.app/watch.delay.strategy=matured` on Swarm/Kubernetes/Nomad) to scan candidate tags in descending order and offer the newest tag that has already matured:

```yaml title="compose.yaml"
services:
  web_app:
    image: web_app:1.2.0
    labels:
      - wud.watch.delay=7d
      - wud.watch.delay.strategy=matured
```

Combined with `watch.delay.from=detected`, WUD records when it first saw each probed candidate (tag and digest), so a newer release does not restart the cool-down of the previous one. A tag moved to another digest starts a new cool-down, and a tag removed from the registry is no longer offered. These detection times are kept per image, so they survive a container recreated with a new id. Candidates probed for the first time count as detected at that moment: after enabling this combination, expect the first updates once a full cool-down has elapsed.

> **Limitations:** `matured` requires tag-based updates. It does not roll back floating digest-only tags (e.g. `latest`): a replaced digest may have been withdrawn on purpose. Use `WUD_WATCHER_{watcher_name}_DELAYMAXCANDIDATES` (default `20`, max `100`) to tune the maximum number of candidate tags probed per check.

### 10. Track the Upstream Image of a Locally Built Container

When a container runs an image you build yourself on top of a public base image (for example Caddy with an extra DNS plugin), the resulting image exists only on your host. There is nothing for WUD to look up in a registry, and every check fails with a registry error.

Set the `image.name` label to the upstream image you build from. WUD then looks that image up instead of your local one and reports new upstream releases. Only the image name is needed: the tag defaults to the tag of your own image, so one variable can drive the base image, the local tag and the lookup.

```yaml title="compose.yaml"
services:
  caddy:
    build:
      context: .
      args:
        CADDY_VERSION: ${CADDY_VERSION}
    image: caddy-porkbun:${CADDY_VERSION}-alpine
    labels:
      - wud.image.name=caddy
```

```dockerfile title="Dockerfile"
ARG CADDY_VERSION
FROM caddy:${CADDY_VERSION}-builder-alpine AS builder
RUN xcaddy build --with github.com/caddy-dns/porkbun

FROM caddy:${CADDY_VERSION}-alpine
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
```

With `CADDY_VERSION=2.9.1`, WUD compares `caddy:2.9.1-alpine` against the tags of `library/caddy` on Docker Hub and reports `2.9.2-alpine` when it is published.

:::note[Docker watcher only]

Upstream image tracking is currently implemented by the Docker watcher. The Kubernetes, Nomad and Swarm watchers do not read the `image.name` label or the OCI base image annotation yet.

:::

#### Using the OCI base image annotation

Instead of naming the upstream image in a WUD label, you can let WUD read the standard OCI annotation `org.opencontainers.image.base.name`. Adding it to your Dockerfile makes the image self-describing for any tool, not only WUD:

```dockerfile title="Dockerfile"
ARG CADDY_VERSION
FROM caddy:${CADDY_VERSION}-alpine
LABEL org.opencontainers.image.base.name="docker.io/library/caddy:${CADDY_VERSION}-alpine"
```

The annotation is only read when the container opts in with the `image.upstream.oci` label:

```yaml title="compose.yaml"
services:
  caddy:
    build: .
    image: caddy-porkbun:${CADDY_VERSION}-alpine
    labels:
      - wud.image.upstream.oci=true
```

When the annotation carries a tag, that tag is the comparison baseline. A pinned digest (`@sha256:...`) is ignored: lookups are made by tag. BuildKit does not set this annotation on its own, so it has to be added explicitly. When both are set, the `image.name` label wins over the annotation.

:::info[Why an opt-in?]

Many published images (for example `ghcr.io/autobrr/qui`) ship this annotation to document the base image they were built from. WUD 9.10.0 read it on every container, which made those containers track their base image (`alpine`) instead of their own releases. Since the next release, the annotation is ignored unless `image.upstream.oci=true` is set, and containers affected by 9.10.0 go back to tracking their own image on the next watch cycle.

:::

:::warning[What changes for these containers]

- **Digest watching is disabled**, even if `wud.watch.digest=true` is set. A locally built image can never share the digest of its base image, so a digest comparison would always report an update.
- **Pull-based update triggers refuse these containers.** The `docker`, `dockercompose` and `nomad` triggers would otherwise pull the plain upstream image and recreate the container from it, dropping your local changes. Manual runs fail with an explicit error; automatic runs skip the container with a warning. Use a notification trigger, or the `command` trigger to run your rebuild script.
- The UI marks these containers with a branch icon in the Containers list and in the container header, shows the tracked upstream image in the **Image** tab, and turns the **Update** button into **Rebuild**: the update dialog only offers `command` triggers and tells you which upstream version to rebuild from. The container keeps displaying its own image name and tag.

:::
