# Introduction

![Docker pulls](https://img.shields.io/docker/pulls/getwud/wud)
![License](https://img.shields.io/github/license/getwud/wud)

## WUD <small>(aka _**What's up Docker?**_)</small>

Keep your containers up to date across any orchestrator!

#### Overview

- <i className="mdi mdi-update" /> **WATCHERS** scan your infrastructure (Docker daemons, Kubernetes clusters...) to discover containers to monitor.
- <i className="mdi mdi-database-search" /> **REGISTRIES** query remote Docker registries to find candidate updates.
- <i className="mdi mdi-bell-ring" /> **TRIGGERS** execute actions when updates are available.

```mermaid
flowchart LR
    W["🔍 <b>1. WATCHERS</b><br/>Discover running containers<br/><i>Docker, Kubernetes, Compose...</i>"]:::watcherNode
    WUD{"⚡ <b>WUD ENGINE</b><br/>Compare versions &amp; digests"}:::wudNode
    R["📦 <b>2. REGISTRIES</b><br/>Check latest tags &amp; manifests<br/><i>Docker Hub, GHCR, Private...</i>"]:::registryNode
    T["🚀 <b>3. TRIGGERS</b><br/>Notify or auto-update<br/><i>Discord, Slack, Compose...</i>"]:::triggerNode

    W -->|"Scan"| WUD
    WUD <-->|"Check"| R
    WUD -->|"Act"| T
```

## Supported triggers

A wide range of triggers are supported:

- **Notifications**: Send alerts via email, mobile push notifications, chat services, and more.
- **Container updates**: Automatically update containers (Docker, Docker Compose, Nomad...).
- **Custom automation**: Trigger arbitrary actions via scripts, HTTP webhooks, message queues (MQTT, Kafka), and more.

:::info
[View the full list of supported triggers](./configuration/triggers/README.md)
:::

## Supported registries

Many container registries are supported out of the box:

- [**Azure Container Registry**](https://azure.microsoft.com/services/container-registry)
- [**AWS Elastic Container Registry**](https://aws.amazon.com/ecr)
- [**Google Container Registry**](https://cloud.google.com/container-registry)
- [**GitHub Container Registry**](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-docker-registry)
- [**Docker Hub (public & private repositories)**](https://hub.docker.com)
- ...

:::info
[View the full list of supported registries](./configuration/registries/README.md)
:::

:::info
[Self-hosted registries are also supported](./configuration/registries/custom/README.md)
:::

## UI & Live Simulator

WUD comes with a modern, responsive web dashboard allowing you to inspect monitored containers, check available updates, and trigger manual automations.

:::tip[Try it without installing!]
Explore the **[Interactive Live Demo](/demo)** right in your browser with simulated homelab containers!
:::

### Containers Overview

On phones, tap the **N updates** badge beside **Containers** to show only containers with an update available. Tap it again to turn off that filter without clearing your other filters. The badge shows the total number of containers with updates, even when other filters narrow the list.

The Containers list shows installed and available versions side by side when they fit. Longer tags move onto separate lines as needed and wrap without being cut off.

![Containers Overview](assets/screenshots/containers-list.png)

### Home Dashboard

![Home Dashboard](assets/screenshots/home-dashboard.png)

### Container Details & Update Insights

![Container Details](assets/screenshots/containers-detail-update.png)

## Integrations

`WUD` is designed to integrate seamlessly with your favorite tools:

- [**Home Assistant**](https://www.home-assistant.io/)
- [**Prometheus**](https://prometheus.io/)
- [**Grafana**](https://grafana.com/)
- [**Authelia**](https://www.authelia.com/)
- ...

## Ready to go?

> [**Follow the quick start guide!**](./quickstart/README.md)

## Contact & Support

- Create a [GitHub issue](https://github.com/getwud/wud/issues) for bug reports, feature requests, or questions.
- Star the project [:star: on GitHub](https://github.com/getwud/wud) or [Buy me a coffee](https://www.buymeacoffee.com/61rUNMm)&nbsp;to support ongoing development!

## License

This project is licensed under the [MIT license](https://github.com/getwud/wud/blob/main/LICENSE).
