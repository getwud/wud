import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# Quick start

## Run the Docker image

The easiest way to get started is to deploy the official _**WUD**_ container image.

<Tabs>
<TabItem value="docker-compose" label="Docker Compose">

```yaml
services:
  whatsupdocker:
    image: getwud/wud
    container_name: wud
    environment:
      - WUD_AUTH_ADMIN_USER=admin
      - WUD_AUTH_ADMIN_PASSWORD=MySecurePassword123
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /path-on-my-host:/store
    ports:
      - 3000:3000
```

</TabItem>
<TabItem value="docker" label="Docker">

```bash
docker run -d --name wud \
  -e WUD_AUTH_ADMIN_USER="admin" \
  -e WUD_AUTH_ADMIN_PASSWORD="MySecurePassword123" \
  -v "/var/run/docker.sock:/var/run/docker.sock" \
  -v "/path-on-my-host:/store" \
  -p 3000:3000 \
  getwud/wud
```

</TabItem>
</Tabs>

:::info[Note that WUD is available on multiple container registries:]

- Docker Hub: `getwud/wud`
- GitHub Container Registry: `ghcr.io/getwud/wud`

:::

:::tip[Persisting WUD state]
Mounting `/store` persists WUD's SQLite database across container restarts and recreations. See the [**storage documentation**](../configuration/storage/README.md) for details.
:::

## Open the UI

[Open the UI](http://localhost:3000) in your browser and verify that everything is running properly.

## Add your first trigger

:::info[Everything running smoothly?]
It's time to [**configure your triggers**](../configuration/triggers/README.md)!
:::

## Going deeper

:::info[Need to fine-tune how WUD monitors your containers?]
Check out the [**watcher documentation**](../configuration/watchers/README.md)!
:::

:::tip[Running in Kubernetes?]
WUD can be deployed natively in your Kubernetes cluster to watch Deployments, StatefulSets, DaemonSets, and CronJobs. Check out the [**Kubernetes Watcher Guide**](../configuration/watchers/kubernetes/README.md) for RBAC manifests and setup instructions.
:::

:::info[Need to integrate other registries (ECR, GCR, GitLab...)?]
Check out the [**registry documentation**](../configuration/registries/README.md).
:::

## Ready-to-go examples

:::info
You can find a **[complete configuration example](../configuration/README.md#complete-example)** illustrating common WUD options.
:::
