---
title: Gitea
description: Configure authentication for Gitea container registries in WUD (What's Up Docker?).
---

import DocHero from '@site/src/components/DocHero';
import { ConfigList, ConfigOption } from '@site/src/components/ConfigOption';
import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# Gitea Container Registry

<DocHero
  icon="gitea"
  badge="⚡ Active by Default"
  badgeType="default"
  description="The gitea registry module connects to self-hosted or public Gitea container registries (docker.gitea.com)."
/>

:::info[Zero-Config for Public Images]
Public packages on `docker.gitea.com` work out of the box with zero configuration. Configure this module to monitor private repositories, avoid anonymous rate limits, or connect to a self-hosted Gitea instance.
:::

---

## ⚙️ Configuration Variables

<ConfigList>
  <ConfigOption
    name="WUD_REGISTRY_GITEA_{registry_name}_URL"
    required={false}
    type="url"
    defaultValue="https://docker.gitea.com"
    supported="Valid HTTP/HTTPS URL">
    Gitea instance base URL (e.g. `https://gitea.example.com`). Defaults to `https://docker.gitea.com`.
  </ConfigOption>

  <ConfigOption name="WUD_REGISTRY_GITEA_{registry_name}_LOGIN"
    type="string"
    required={true}
    supported="Required when password/token is provided">
    Gitea username
  </ConfigOption>

  <ConfigOption name="WUD_REGISTRY_GITEA_{registry_name}_PASSWORD"
    type="string"
    required={true}
    supported="Required when username is provided">
    Gitea password or Personal Access Token (PAT)
  </ConfigOption>

  <ConfigOption name="WUD_REGISTRY_GITEA_{registry_name}_AUTH"
    type="string"
    required={false}
    supported="Base64-encoded username:password (mutually exclusive with LOGIN/PASSWORD)">
    Direct Base64-encoded `username:password` string
  </ConfigOption>
</ConfigList>

---

## 🚀 Examples

### Authenticate with a Self-Hosted Gitea Instance

<Tabs>
<TabItem value="docker-compose" label="Docker Compose">

```yaml
services:
  whatsupdocker:
    image: getwud/wud
    environment:
      - WUD_REGISTRY_GITEA_LOCAL_URL=https://gitea.example.com
      - WUD_REGISTRY_GITEA_LOCAL_LOGIN=johndoe
      - WUD_REGISTRY_GITEA_LOCAL_PASSWORD=secret_token_12345
```

</TabItem>
<TabItem value="docker" label="Docker">

```bash
docker run \
  -e WUD_REGISTRY_GITEA_LOCAL_URL="https://gitea.example.com" \
  -e WUD_REGISTRY_GITEA_LOCAL_LOGIN="johndoe" \
  -e WUD_REGISTRY_GITEA_LOCAL_PASSWORD="secret_token_12345" \
  getwud/wud
```

</TabItem>
</Tabs>
