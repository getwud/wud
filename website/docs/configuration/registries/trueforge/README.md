---
title: TrueForge
description: Configure integration for TrueForge OCI Registry and ContainerForge in WUD (What's Up Docker?).
---

import DocHero from '@site/src/components/DocHero';
import { ConfigList, ConfigOption } from '@site/src/components/ConfigOption';

# TrueForge

<DocHero
  icon="trueforge"
  badge="⚡ Active by Default"
  badgeType="default"
  description="The trueforge registry module provides integration for the TrueForge OCI Registry and container images maintained by the ContainerForge project."
/>

:::info[Zero-Config for Public Images]
Public images hosted on TrueForge work out of the box with zero configuration. WUD automatically identifies TrueForge image URLs and tracks available tags.
:::

---

## ⚙️ Configuration Variables

<ConfigList>
  <ConfigOption
    name="WUD_REGISTRY_TRUEFORGE_{registry_name}_SEMVERCURSOR"
    required={false}
    type="boolean"
    defaultValue="true"
    supported="true | false">
    Enable cursor pagination starting from the container's current tag when checking semver updates on TrueForge. Drastically reduces API requests and avoids HTTP 429 rate limits for large repositories. Supported in both authenticated and anonymous modes.
  </ConfigOption>
</ConfigList>

---

## 🚀 Examples

### Disable Semver Cursor for TrueForge Requests

An anonymous registry configuration can configure `semvercursor` without credentials (for example, to fall back to a full tag scan):

```yaml
services:
  whatsupdocker:
    image: getwud/wud
    environment:
      - WUD_REGISTRY_TRUEFORGE_PUBLIC_SEMVERCURSOR=false
```
