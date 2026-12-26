import DocHero from '@site/src/components/DocHero';
import { ConfigList, ConfigOption } from '@site/src/components/ConfigOption';
import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# Kubernetes Watcher

<DocHero
  icon="kubernetes"
  badge="Kubernetes"
  badgeType="info"
  description="The Kubernetes watcher discovers and monitors workloads running in Kubernetes clusters, reporting when newer image versions are available."
/>

:::info[Supported workload types]

- `Deployment`
- `StatefulSet`
- `DaemonSet`
- `CronJob`

:::

---

## Prerequisites

WUD must be able to reach the Kubernetes API server. Two modes are supported:

- **In-cluster** (default): WUD runs inside the cluster with an appropriate `ServiceAccount`.
- **Out-of-cluster**: provide a path to a `kubeconfig` file via `WUD_WATCHER_KUBERNETES_{name}_KUBECONFIG`.

---

## RBAC (In-Cluster Mode)

When running WUD inside a Kubernetes cluster, configure the following RBAC resources so that WUD can read workloads, nodes, and pods:

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: wud
  namespace: wud
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: wud-reader
rules:
  - apiGroups: ["apps"]
    resources: ["deployments", "statefulsets", "daemonsets"]
    verbs: ["get", "list"]
  - apiGroups: ["batch"]
    resources: ["cronjobs"]
    verbs: ["get", "list"]
  - apiGroups: [""]
    resources: ["nodes", "pods"]
    verbs: ["get", "list"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: wud-reader-binding
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: wud-reader
subjects:
  - kind: ServiceAccount
    name: wud
    namespace: wud
```

---

## Configuration Options

<ConfigList>
  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_CRON"
    required={false}
    type="string"
    defaultValue="0 * * * *"
    supported="[Valid CRON expression](https://crontab.guru/)">
    CRON schedule for automatic checks
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_DELAY"
    type="string"
    required={false}
    supported="Duration string (e.g. `30s`, `10m`, `24h`, `3d`, `1w`)">
    Cool-down period before considering an update available for discovered workloads
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_DELAYFROM"
    type="string"
    required={false}
    defaultValue="created"
    supported="`created`, `detected`">
    Start of the cool-down period: image creation date (`created`) or first detection by WUD (`detected`)
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_DELAYMAJOR"
    type="string"
    required={false}
    supported="Duration string (e.g. `0s`, `24h`, `7d`, `14d`)">
    Cool-down period specifically for SemVer **major** updates (falls back to `DELAY` when unset)
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_DELAYMINOR"
    type="string"
    required={false}
    supported="Duration string (e.g. `0s`, `12h`, `3d`, `1w`)">
    Cool-down period specifically for SemVer **minor** updates (falls back to `DELAY` when unset)
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_DELAYPATCH"
    type="string"
    required={false}
    supported="Duration string (e.g. `0s`, `6h`, `1d`)">
    Cool-down period specifically for SemVer **patch** updates (falls back to `DELAY` when unset)
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_DELAYSTRATEGY"
    type="string"
    required={false}
    defaultValue="latest"
    supported="`latest`, `matured`">
    Cool-down candidate selection strategy: newest tag only (`latest`) or newest matured tag (`matured`). Incompatible with `DELAYFROM=detected` (falls back to `latest`) and does not apply to floating digest-only tags.
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_DELAYMAXCANDIDATES"
    type="number"
    required={false}
    defaultValue="20"
    supported="Integer between `1` and `100`">
    Maximum number of candidate tags probed per check when `DELAYSTRATEGY=matured` is active
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_JITTER"
    type="integer"
    required={false}
    defaultValue="60000"
    supported="> 0">
    Random jitter in milliseconds applied to the CRON schedule
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_KUBECONFIG"
    type="path"
    required={false}
    supported="File path">
    Path to a kubeconfig file. When omitted, in-cluster ServiceAccount is used.
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_NAMESPACE"
    type="string"
    required={false}
    defaultValue="">
    Kubernetes namespace to watch. Empty means all namespaces.
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_WATCHATSTART"
    type="boolean"
    required={false}
    defaultValue="true">
    Trigger a watch cycle immediately at startup
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_WATCHBYDEFAULT"
    type="boolean"
    required={false}
    defaultValue="true">
    If true, all workloads are watched unless explicitly opted out
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_WATCHDIGESTDEFAULT"
    type="boolean"
    required={false}>
    Default behavior for digest watching on non-semver images
  </ConfigOption>

  <ConfigOption
    name="WUD_WATCHER_KUBERNETES_{name}_WORKLOADTYPES"
    type="string"
    required={false}
    defaultValue="Deployment,StatefulSet,DaemonSet,CronJob"
    supported="Comma-separated list or JSON array: Deployment, StatefulSet, DaemonSet, CronJob">
    Workload kinds to discover and monitor
  </ConfigOption>
</ConfigList>

---

## Workload Customization & Annotations

WUD supports annotations on Kubernetes workloads to fine-tune update discovery, filtering, and notifications.

### Supported Prefixes

- **Canonical (Recommended)**: `getwud.app/<property>`
- **Short alias**: `wud/<property>`
- **Legacy**: `wud.getwud.io/<property>`

:::tip[Fine-tune your workloads]
Looking for detailed examples, regex filtering, tag transforms, or digest watching?
Check out the comprehensive [**Container & Workload Customization guide**](../labels.md).
:::

### Multi-Container Pods

Suffix any annotation with `.<container_name>` to target a specific container within a multi-container pod:

```yaml
annotations:
  getwud.app/display.name.nginx: "My Nginx"
  getwud.app/display.name.sidecar: "My Sidecar"
  getwud.app/watch.digest.nginx: "true"
```

---

## Examples

<Tabs>
<TabItem value="in-cluster" label="In-Cluster (default)">

```bash
WUD_WATCHER_KUBERNETES_MYCLUSTER_NAMESPACE=production
WUD_WATCHER_KUBERNETES_MYCLUSTER_WATCHBYDEFAULT=false
```

</TabItem>
<TabItem value="kubeconfig" label="Out-of-Cluster (kubeconfig)">

```bash
WUD_WATCHER_KUBERNETES_HOMELAB_KUBECONFIG=/home/wud/.kube/config
WUD_WATCHER_KUBERNETES_HOMELAB_NAMESPACE=default
```

</TabItem>
<TabItem value="annotation" label="Deployment with annotations">

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: my-nginx
  namespace: production
  annotations:
    getwud.app/watch: "true"
    getwud.app/tag.include: "^1\\.27\\..*"
    getwud.app/display.name: "My Nginx"
    getwud.app/display.icon: "mdi:nginx"
spec:
  selector:
    matchLabels:
      app: my-nginx
  template:
    metadata:
      labels:
        app: my-nginx
    spec:
      containers:
        - name: nginx
          image: nginx:1.27.0
```

</TabItem>
</Tabs>

---

## Container ID format

WUD builds a unique ID for each watched container:

```text
{namespace}_{kind}_{workloadName}_{containerName}
```

Example: `production_deployment_my-nginx_nginx`
