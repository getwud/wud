---
title: ntfy
description: Send container update push notifications via ntfy in WUD (What's Up Docker?).
---

import DocHero from '@site/src/components/DocHero';
import { ConfigList, ConfigOption } from '@site/src/components/ConfigOption';
import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# ntfy

<DocHero
  icon="ntfy"
  description="The ntfy trigger sends push notifications to any ntfy.sh topic or self-hosted ntfy server with priority levels, tags, and action buttons."
/>

---

## ⚙️ Configuration Variables

<ConfigList>
  <ConfigOption name="WUD_TRIGGER_NTFY_{trigger_name}_TOPIC"
    required={true}
    type="string"
    supported="Valid ntfy topic name">
    Target ntfy topic name
  </ConfigOption>

  <ConfigOption
    name="WUD_TRIGGER_NTFY_{trigger_name}_URL"
    required={false}
    type="url"
    defaultValue="https://ntfy.sh"
    supported="Valid HTTP/HTTPS URL">
    ntfy server base URL
  </ConfigOption>

  <ConfigOption
    name="WUD_TRIGGER_NTFY_{trigger_name}_PRIORITY"
    required={false}
    type="integer"
    defaultValue="3"
    supported="Integer between `1` (min) and `5` (max) [see docs](https://docs.ntfy.sh/publish/#message-priority)">
    ntfy notification priority
  </ConfigOption>

  <ConfigOption
    name="WUD_TRIGGER_NTFY_{trigger_name}_TAGS"
    required={false}
    type="string"
    supported="Comma-separated tags or emojis">
    List of tags and/or emojis (e.g. `whale,package` or `warning`) [see docs](https://docs.ntfy.sh/publish/#tags-emojis)
  </ConfigOption>

  <ConfigOption
    name="WUD_TRIGGER_NTFY_{trigger_name}_ICON"
    required={false}
    type="url"
    supported="Valid HTTP/HTTPS URL">
    Custom icon URL to display with the notification [see docs](https://docs.ntfy.sh/publish/#icons)
  </ConfigOption>

  <ConfigOption
    name="WUD_TRIGGER_NTFY_{trigger_name}_CLICK"
    required={false}
    type="string"
    supported="URL or string template (e.g. `${link}`, `${container.link}`)">
    URL to open when the notification is clicked [see docs](https://docs.ntfy.sh/publish/#click-action)
  </ConfigOption>

  <ConfigOption
    name="WUD_TRIGGER_NTFY_{trigger_name}_MARKDOWN"
    required={false}
    type="boolean"
    defaultValue="false">
    Enable Markdown formatting in notification messages (such as bold text, code spans, lists, and clickable links) [see docs](https://docs.ntfy.sh/publish/#markdown-formatting)
  </ConfigOption>

  <ConfigOption name="WUD_TRIGGER_NTFY_{trigger_name}_AUTH_TOKEN"
    required={false}
    type="string"
    supported="Bearer token">
    Access token (for Bearer authentication on protected topics)
  </ConfigOption>

  <ConfigOption
    name="WUD_TRIGGER_NTFY_{trigger_name}_AUTH_USER"
    required={false}
    type="string">
    Username (for Basic authentication)
  </ConfigOption>

  <ConfigOption
    name="WUD_TRIGGER_NTFY_{trigger_name}_AUTH_PASSWORD"
    required={false}
    type="string">
    Password (for Basic authentication)
  </ConfigOption>
  <ConfigOption
    name="WUD_TRIGGER_NTFY_{trigger_name}_MEANINGFULONLY"
    required={false}
    type="boolean"
    defaultValue="false">
    Wait for verified meaningful evidence before automatic digest notifications
  </ConfigOption>

  <ConfigOption
    name="WUD_TRIGGER_NTFY_{trigger_name}_ENRICHUPDATES"
    required={false}
    type="boolean"
    defaultValue="false">
    Notify about each new digest candidate with verified update details when available
  </ConfigOption>

</ConfigList>

:::info
This trigger also supports all [common trigger configuration options](../README.md#common-trigger-configuration) (such as thresholds, scheduling, and batching).
:::

---

## 🚀 Examples

### Public ntfy.sh Service

<Tabs>
<TabItem value="docker-compose" label="Docker Compose">

```yaml
services:
  whatsupdocker:
    image: getwud/wud
    environment:
      - WUD_TRIGGER_NTFY_LOCAL_TOPIC=my_unique_wud_topic
      - WUD_TRIGGER_NTFY_LOCAL_PRIORITY=3
```

</TabItem>
<TabItem value="docker" label="Docker">

```bash
docker run \
  -e WUD_TRIGGER_NTFY_LOCAL_TOPIC="my_unique_wud_topic" \
  -e WUD_TRIGGER_NTFY_LOCAL_PRIORITY=3 \
  getwud/wud
```

</TabItem>
</Tabs>

### Self-Hosted Protected ntfy Server

<Tabs>
<TabItem value="docker-compose" label="Docker Compose">

```yaml
services:
  whatsupdocker:
    image: getwud/wud
    environment:
      - WUD_TRIGGER_NTFY_LOCAL_URL=https://ntfy.example.com
      - WUD_TRIGGER_NTFY_LOCAL_TOPIC=alerts
      - WUD_TRIGGER_NTFY_LOCAL_AUTH_TOKEN=tk_1234567890abcdef
```

</TabItem>
<TabItem value="docker" label="Docker">

```bash
docker run \
  -e WUD_TRIGGER_NTFY_LOCAL_URL="https://ntfy.example.com" \
  -e WUD_TRIGGER_NTFY_LOCAL_TOPIC="alerts" \
  -e WUD_TRIGGER_NTFY_LOCAL_AUTH_TOKEN="tk_1234567890abcdef" \
  getwud/wud
```

</TabItem>
</Tabs>

### Batch Notifications with Markdown Formatting

Enable `MARKDOWN=true` alongside a custom [`SIMPLEBODY`](../README.md#-template-placeholders--variables) template to send formatted notifications with bold container names and clickable release notes links (each item is automatically rendered as a Markdown list entry in `batch` mode):

<Tabs>
<TabItem value="docker-compose" label="Docker Compose">

```yaml
services:
  whatsupdocker:
    image: getwud/wud
    environment:
      - WUD_TRIGGER_NTFY_LOCAL_TOPIC=my_unique_wud_topic
      - WUD_TRIGGER_NTFY_LOCAL_MODE=batch
      - WUD_TRIGGER_NTFY_LOCAL_MARKDOWN=true
      - 'WUD_TRIGGER_NTFY_LOCAL_SIMPLEBODY=**$${container.name}**: $${local} -> $${remote}$${link ? " ([release notes](" + link + "))" : ""}'
```

</TabItem>
<TabItem value="docker" label="Docker">

```bash
docker run \
  -e WUD_TRIGGER_NTFY_LOCAL_TOPIC="my_unique_wud_topic" \
  -e WUD_TRIGGER_NTFY_LOCAL_MODE="batch" \
  -e WUD_TRIGGER_NTFY_LOCAL_MARKDOWN="true" \
  -e 'WUD_TRIGGER_NTFY_LOCAL_SIMPLEBODY=**${container.name}**: ${local} -> ${remote}${link ? " ([release notes](" + link + "))" : ""}' \
  getwud/wud
```

</TabItem>
</Tabs>

:::note

- **Template syntax**: WUD evaluates `SIMPLEBODY` as a JavaScript template literal—avoid unescaped backticks (`` ` ``) in your template, and escape `$` as `$$` in Docker Compose files.
- **Client rendering**: Depending on the ntfy client and platform, OS push or lock-screen previews may still display raw Markdown characters while the message view inside the ntfy app renders formatted Markdown.

:::

### Meaningful-only notifications

Enable `WUD_UPDATECLASSIFICATION_ENABLED=true` and `WUD_TRIGGER_NTFY_LOCAL_MEANINGFULONLY=true`.

Automatic digest notifications wait for verified application, dependency, or security changes. Identical, pending, unsupported, and unverified digest changes are withheld but remain visible in WUD.

With `ONCE=true`, already reported package and security changes are filtered across rebuilt image candidates for the same installed image. New verified changes remain eligible. When comparable evidence is unavailable, including application or base changes, filtering retains the existing image-based behavior. `ONCE=false` retains repeat notifications.

Ordinary tag notifications retain existing behavior. Pending delivery and duplicate prevention state use the configured WUD storage directory. Persistent writable storage is required for restart recovery. Failed delivery remains eligible for retry. An interruption between remote delivery and the local state write may produce a duplicate.

### Per-update evidence enrichment

Set `WUD_TRIGGER_NTFY_LOCAL_ENRICHUPDATES=true` and enable `WUD_UPDATECLASSIFICATION_ENABLED=true`. Do not combine this mode with `MEANINGFULONLY=true`.

Supported digest candidates wait for verified evidence for up to five minutes. Verified application versions, publisher release highlights and links are included when available. Both evidence-aware modes include verified package names and version changes, including additions and removals from complete publisher inventories. Large dependency lists are bounded to preserve existing notification context. Supported build publishers can also provide commit highlights from verified source comparisons. Source comparisons do not establish functional changes or security fixes by themselves. Missing evidence falls back to an explicitly unverified digest notification. With `ONCE=true`, recent exact delivery receipts persist across restarts. Ordinary tag updates retain their existing behavior. Persistent writable storage is required for restart recovery.
