---
title: Registries
description: Overview of container registry integrations and authentication in WUD (What's Up Docker?).
---

import { RegistryGrid, RegistryCard } from '@site/src/components/RegistryCard';
import { ConfigList, ConfigOption } from '@site/src/components/ConfigOption';
import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# Registries

WUD inspects remote container registries to discover image tags, digest hashes, and semver updates for your monitored containers.

To check matching images immediately after a push, configure [Registry Webhooks](./webhooks.md) on a supported registry instance. Scheduled polling remains available as fallback.

:::tip[How WUD Resolves Registries]
When WUD monitors a container (e.g. `redis:7-alpine` or `ghcr.io/owner/app:1.2.0`), it parses the image name to detect the target registry domain automatically.
:::

---

## Default Registries

By default, WUD automatically registers built-in anonymous `*.public` instances for all zero-config public registries. If you only pull images from a few registries, you can restrict or disable these built-in defaults with `WUD_REGISTRY_DEFAULTS`.

<ConfigList>
  <ConfigOption
    name="WUD_REGISTRY_DEFAULTS"
    required={false}
    type="boolean | string"
    defaultValue="true"
    supported={
      <>
        <code>true</code>, <code>false</code>, or a comma-separated list of built-in default provider names
      </>
    }>
    Controls which built-in <code>*.public</code> default registries are automatically registered at startup. Set to <code>false</code> to disable all automatic defaults, or pass a comma-separated allow-list (case-insensitive, trimmed, e.g. <code>hub,ghcr,lscr</code>) to enable only those defaults. Unknown provider names fail validation at startup.
  </ConfigOption>
</ConfigList>

Supported built-in default provider names: `alibaba`, `codeberg`, `docr`, `ecr`, `elastic`, `forgejo`, `gcr`, `ghcr`, `gitea`, `gitlab`, `harbor`, `hub`, `icr`, `jfrog`, `linode`, `lscr`, `nexus`, `ocir`, `proget`, `quay`, `scaleway`, `trueforge`.

`WUD_REGISTRY_DEFAULTS` only controls auto-registration of built-in `*.public` defaults. Any explicitly configured `WUD_REGISTRY_{REGISTRY_TYPE}_{REGISTRY_NAME}_*` instance (including `WUD_REGISTRY_HUB_PUBLIC_*` when `WUD_REGISTRY_DEFAULTS=false`) is still registered.

:::warning[Excluded Registries]
Disabling defaults (or omitting a provider from the allow-list) causes containers from excluded registries to report `No Registry Provider found` unless an instance for that registry is explicitly configured.
:::

<Tabs>
<TabItem value="docker-compose" label="Docker Compose">

```yaml
services:
  whatsupdocker:
    image: getwud/wud
    ...
    environment:
      # Option 1: Register only selected built-in defaults
      - WUD_REGISTRY_DEFAULTS=hub,ghcr,lscr

      # Option 2: Disable all automatic defaults and configure only what you need
      # - WUD_REGISTRY_DEFAULTS=false
      # - WUD_REGISTRY_HUB_PUBLIC_LOGIN=myuser
      # - WUD_REGISTRY_HUB_PUBLIC_TOKEN=mytoken
```

</TabItem>
<TabItem value="docker" label="Docker">

```bash
# Option 1: Register only selected built-in defaults
docker run \
  -e WUD_REGISTRY_DEFAULTS=hub,ghcr,lscr \
  ...
  getwud/wud

# Option 2: Disable all automatic defaults and configure only what you need
docker run \
  -e WUD_REGISTRY_DEFAULTS=false \
  -e WUD_REGISTRY_HUB_PUBLIC_LOGIN=myuser \
  -e WUD_REGISTRY_HUB_PUBLIC_TOKEN=mytoken \
  ...
  getwud/wud
```

</TabItem>
</Tabs>

---

## Request Throttling

WUD limits requests independently for each configured registry instance. Requests above the limit wait in FIFO order, so one registry cannot consume the capacity of another.

<ConfigList>
  <ConfigOption
    name="WUD_REGISTRY_{REGISTRY_TYPE}_{REGISTRY_NAME}_CONCURRENCY"
    required={false}
    type="integer"
    defaultValue="2"
    supported="Any integer greater than or equal to 1">
    Maximum number of active requests for this registry instance. An invalid value prevents the registry from registering.
  </ConfigOption>
  <ConfigOption
    name="WUD_REGISTRY_{REGISTRY_TYPE}_{REGISTRY_NAME}_PULLCONCURRENCY"
    required={false}
    type="integer"
    defaultValue="1"
    supported="Any integer greater than or equal to 1">
    Maximum number of image pulls the Docker trigger runs at once against this registry instance. Pulls are queued in FIFO order. An invalid value prevents the registry from registering.
  </ConfigOption>
  <ConfigOption
    name="WUD_REGISTRY_{REGISTRY_TYPE}_{REGISTRY_NAME}_MAXPAGES"
    required={false}
    type="integer"
    defaultValue="undefined (unlimited)"
    supported="Any integer greater than or equal to 1">
    Maximum number of tag pagination pages to fetch when querying repository tags. Acts as a safety ceiling for registries with very large tag catalogs.
  </ConfigOption>
  <ConfigOption
    name="WUD_REGISTRY_{REGISTRY_TYPE}_{REGISTRY_NAME}_PAGETHROTTLE"
    required={false}
    type="integer"
    defaultValue="0"
    supported="Any integer greater than or equal to 0">
    Delay in milliseconds between consecutive tag page requests. Useful to pace pagination and avoid triggering registry rate limit thresholds.
  </ConfigOption>
  <ConfigOption
    name="WUD_REGISTRY_{REGISTRY_TYPE}_{REGISTRY_NAME}_TAGCACHETTL"
    required={false}
    type="integer"
    defaultValue="300"
    supported="Any integer greater than or equal to 0">
    Duration in seconds to cache fetched tags in memory per repository. Set to 0 to disable caching.
  </ConfigOption>
</ConfigList>

When a registry returns HTTP 429, WUD normally retries twice. It honors `Retry-After` values up to 60 seconds. Otherwise it waits for a jittered 1–2 seconds before the first retry and 2–4 seconds before the second. Request slots are released during these delays. Longer retry windows are deferred to the next normal scan, and non-429 failures are not retried. [SemVer tag alias lookups](../watchers/labels.md#semver-tag-aliases) stop on the first HTTP 429.

Image pulls made by the Docker trigger go through the Docker daemon rather than these requests, so they have their own limit (`PULLCONCURRENCY`). When a pull is rate limited (HTTP 429 or `toomanyrequests`), WUD holds back every queued pull from that registry and retries up to three times, waiting a jittered 1–2, 2–4 and 4–8 seconds (or the registry's `retry-after`, when longer and no more than 60 seconds). The pull runs before the container is stopped, so a retry causes no downtime. Other pull failures are not retried.

Retry timing is fixed and is not separately configurable.

---

## Proxy Support

When running in an environment behind a corporate or forward HTTP proxy, WUD automatically routes outgoing registry requests through the proxy using standard environment variables:

- `HTTP_PROXY` / `http_proxy`: Proxy URL for HTTP requests (e.g. `http://proxy.corp.example.com:3128`). Also used as fallback for HTTPS requests via HTTP `CONNECT` tunneling when `HTTPS_PROXY` is not set.
- `HTTPS_PROXY` / `https_proxy`: Proxy URL for HTTPS requests (e.g. `http://proxy.corp.example.com:3128` or `socks5://proxy.corp.example.com:1080`).
- `NO_PROXY` / `no_proxy`: Comma-separated list of domain suffixes or IP addresses to bypass the proxy (e.g. `localhost,127.0.0.1,.internal.company.com`).
- `NODE_EXTRA_CA_CERTS`: Absolute path to a file containing additional trusted root/intermediate certificates (in PEM format) when connecting through TLS-intercepting corporate proxies or private registries.

HTTPS requests through HTTP proxies are established via `CONNECT` tunneling.

You can also configure a dedicated proxy on a specific registry instance:

<ConfigList>
  <ConfigOption
    name="WUD_REGISTRY_{REGISTRY_TYPE}_{REGISTRY_NAME}_PROXY"
    required={false}
    type="string"
    defaultValue="undefined"
    supported="Valid HTTP/HTTPS/SOCKS proxy URL">
    Dedicated proxy URL to route requests for this registry instance.
  </ConfigOption>
</ConfigList>

---

## ⚡ Active by Default (Zero-Config for Public Images)

These registries **work out of the box with zero configuration** for public images.

You only need to configure environment variables if you want to:

- Access **private repositories**
- Increase **API rate limits** (e.g. Docker Hub authenticated tier)
- Connect to a **self-hosted instance** (e.g. on-premise Forgejo or Quay)

<RegistryGrid>
  <RegistryCard
    title="Alibaba Cloud (ACR)"
    href="/docs/configuration/registries/alibaba"
    defaultSupport={true}
    description="Monitors public images on Alibaba Cloud Container Registry (*.aliyuncs.com) anonymously."
  />

  <RegistryCard
    title="AWS ECR Public"
    href="/docs/configuration/registries/ecr"
    defaultSupport={true}
    description="Monitors public images hosted on Amazon ECR Public Gallery anonymously without AWS credentials."
  />

  <RegistryCard
    title="Codeberg"
    href="/docs/configuration/registries/codeberg"
    defaultSupport={true}
    description="Public Codeberg images supported anonymously. Configure access tokens for private packages."
  />

  <RegistryCard
    title="DigitalOcean (DOCR)"
    href="/docs/configuration/registries/docr"
    defaultSupport={true}
    description="Monitors public repositories on DigitalOcean Container Registry anonymously out of the box."
  />

  <RegistryCard
    title="Docker Hub"
    href="/docs/configuration/registries/hub"
    defaultSupport={true}
    description="Monitors public images anonymously by default. Configure username and PAT/password for private repos or increased rate limits."
  />

  <RegistryCard
    title="Elastic Container Registry"
    href="/docs/configuration/registries/elastic"
    defaultSupport={true}
    description="Monitors public images on Elastic Container Registry (docker.elastic.co) anonymously out of the box."
  />

  <RegistryCard
    title="Forgejo"
    href="/docs/configuration/registries/forgejo"
    defaultSupport={true}
    description="Public images on code.forgejo.org supported anonymously. Configure instance URL and tokens for self-hosted Forgejo."
  />

  <RegistryCard
    title="Gitea"
    href="/docs/configuration/registries/gitea"
    defaultSupport={true}
    description="Public images on docker.gitea.com supported anonymously. Configure instance URL and tokens for private packages or self-hosted Gitea."
  />

  <RegistryCard
    title="GitHub Container Registry (GHCR)"
    href="/docs/configuration/registries/ghcr"
    defaultSupport={true}
    description="Monitors public packages anonymously out of the box. Configure a GitHub Personal Access Token (PAT) for private packages."
  />

  <RegistryCard
    title="GitLab"
    href="/docs/configuration/registries/gitlab"
    defaultSupport={true}
    description="Monitors public images anonymously on registry.gitlab.com by default. Configure a GitLab Personal Access Token for private repositories or self-hosted instances."
  />

  <RegistryCard
    title="Google Container Registry (GCR)"
    href="/docs/configuration/registries/gcr"
    defaultSupport={true}
    description="Public images supported anonymously. Configure a Google Service Account JSON key for private images and Artifact Registry."
  />

  <RegistryCard
    title="IBM Cloud (ICR)"
    href="/docs/configuration/registries/icr"
    defaultSupport={true}
    description="Monitors public namespaces on IBM Cloud Container Registry (*.icr.io) anonymously."
  />

  <RegistryCard
    title="JFrog Artifactory"
    href="/docs/configuration/registries/jfrog"
    defaultSupport={true}
    description="Monitors public images hosted on JFrog Cloud (*.jfrog.io) anonymously."
  />

  <RegistryCard
    title="LinuxServer (LSCR)"
    href="/docs/configuration/registries/lscr"
    defaultSupport={true}
    description="Seamless tag and update monitoring for the entire LinuxServer.io container ecosystem."
  />

  <RegistryCard
    title="Oracle Cloud (OCIR)"
    href="/docs/configuration/registries/ocir"
    defaultSupport={true}
    description="Monitors public images on Oracle Cloud Infrastructure Registry (*.ocir.io) anonymously."
  />

  <RegistryCard
    title="Quay"
    href="/docs/configuration/registries/quay"
    defaultSupport={true}
    description="Red Hat Quay public images supported anonymously. Supports custom tokens for private repos and on-prem Quay clusters."
  />

  <RegistryCard
    title="Scaleway"
    href="/docs/configuration/registries/scaleway"
    defaultSupport={true}
    description="Monitors public namespaces on Scaleway Container Registry (rg.<region>.scw.cloud) anonymously."
  />

  <RegistryCard
    title="TrueForge"
    href="/docs/configuration/registries/trueforge"
    defaultSupport={true}
    description="Public TrueForge OCI image registry support out of the box."
  />
</RegistryGrid>

---

## 🔐 Dedicated Setup Required

These registries host private images or custom infrastructure and **require explicit credentials or endpoint configuration** before WUD can monitor your containers.

<RegistryGrid>
  <RegistryCard
    title="AWS ECR (Private)"
    href="/docs/configuration/registries/ecr"
    defaultSupport={false}
    description="Requires AWS Access Key ID, Secret Access Key, or IAM role credentials to authenticate with private Amazon ECR repositories."
  />

  <RegistryCard
    title="Azure Container Registry (ACR)"
    href="/docs/configuration/registries/acr"
    defaultSupport={false}
    description="Requires an Azure Service Principal Client ID and Client Secret to authenticate against private Azure ACR registries."
  />

  <RegistryCard
    title="Custom / Self-Hosted OCI"
    href="/docs/configuration/registries/custom"
    defaultSupport={false}
    description="Generic provider for standalone Docker Registry v2 instances."
  />

  <RegistryCard
    title="Docker Hardened Images (DHI)"
    href="/docs/configuration/registries/dhi"
    defaultSupport={false}
    description="Requires Docker Hub credentials (username and Personal Access Token) to authenticate with dhi.io."
  />

  <RegistryCard
    title="Harbor"
    href="/docs/configuration/registries/harbor"
    defaultSupport={false}
    description="Requires your CNCF Harbor instance URL and optional robot account or user credentials."
  />

  <RegistryCard
    title="Inedo ProGet"
    href="/docs/configuration/registries/proget"
    defaultSupport={false}
    description="Requires your Inedo ProGet feed URL and API key or user credentials."
  />

  <RegistryCard
    title="Linode (Akamai)"
    href="/docs/configuration/registries/linode"
    defaultSupport={false}
    description="Requires your Linode / LKE private registry URL and access credentials."
  />

  <RegistryCard
    title="Sonatype Nexus"
    href="/docs/configuration/registries/nexus"
    defaultSupport={false}
    description="Requires your Sonatype Nexus Repository Docker connector URL and credentials."
  />
</RegistryGrid>
