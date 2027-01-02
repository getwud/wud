import { apiFetch, ProviderIconItem, resolveProviderIcon, url } from "./base";
import { isDemoMode, mockService } from "./mock";
import type { TriggerResource, TriggerRunResult } from "@/types";

const DEFAULT_TRIGGER_ICON = "mdi-bell-ring";

const TRIGGER_PROVIDER_ICONS: Record<string, string> = {
  amqp: "simple-icons:rabbitmq",
  apprise: "selfhst:apprise",
  bark: "mdi:cellphone-sound",
  command: "mdi:console-line",
  discord: "logos:discord-icon",
  docker: "logos:docker-icon",
  dockercompose: "logos:docker-icon",
  "docker-compose": "logos:docker-icon",
  githubactions: "logos:github-actions",
  gitlabci: "logos:gitlab",
  gotify: "selfhst:gotify",
  homeassistant: "selfhst:home-assistant",
  "homeassistant-mqtt": "selfhst:home-assistant",
  http: "mdi:webhook",
  ifttt: "simple-icons:ifttt",
  kafka: "logos:kafka-icon",
  matrix: "simple-icons:matrix",
  mattermost: "logos:mattermost-icon",
  mqtt: "selfhst:mqtt",
  nats: "logos:nats-icon",
  nomad: "logos:nomad-icon",
  ntfy: "selfhst:ntfy",
  opsgenie: "logos:opsgenie",
  pagerduty: "logos:pagerduty-icon",
  prowl: "mdi:bell-badge-outline",
  pushover: "selfhst:pushover",
  rocketchat: "simple-icons:rocketdotchat",
  signal: "logos:signal",
  slack: "logos:slack-icon",
  smtp: "mdi:email-fast-outline",
  telegram: "logos:telegram",
  uptimekuma: "selfhst:uptime-kuma",
  whatsapp: "logos:whatsapp-icon",
  zulip: "logos:zulip-icon",
};

let triggersCache: ProviderIconItem[] = [];

/**
 * Get trigger component icon.
 * @returns {string}
 */
function getTriggerIcon(): string {
  return DEFAULT_TRIGGER_ICON;
}

/**
 * Get trigger provider icon (slack, discord, docker...).
 * @param provider
 * @param triggerItem
 * @returns {string}
 */
function getTriggerProviderIcon(provider: string, triggerItem?: ProviderIconItem): string {
  return resolveProviderIcon(provider, TRIGGER_PROVIDER_ICONS, DEFAULT_TRIGGER_ICON, {
    item: triggerItem,
    cache: triggersCache,
    caseInsensitive: true,
  });
}

/**
 * get all triggers.
 */
async function getAllTriggers(): Promise<TriggerResource[]> {
  const data = isDemoMode()
    ? await mockService.getAllTriggers()
    : await apiFetch<TriggerResource[]>("api/triggers");

  if (Array.isArray(data)) {
    const triggers = data.map((trigger: TriggerResource) => {
      const configIcon =
        typeof trigger?.configuration?.icon === "string"
          ? trigger.configuration.icon
          : undefined;
      return {
        ...trigger,
        icon: configIcon || getTriggerProviderIcon(trigger.type || "", trigger),
      };
    });
    triggersCache = triggers;
    return triggers;
  }

  triggersCache = [];
  return data;
}

/**
 * Run trigger on a container.
 */
async function runTrigger({
  triggerType,
  triggerName,
  container,
}: {
  triggerType: string;
  triggerName: string;
  container?: Record<string, unknown>;
}): Promise<TriggerRunResult> {
  if (isDemoMode()) {
    return mockService.runTrigger({ triggerType, triggerName, container });
  }
  const response = await fetch(url(`api/triggers/${triggerType}/${triggerName}`), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(container),
  });
  const json = (await response.json()) as TriggerRunResult & { error?: string };
  if (response.status !== 200) {
    throw new Error(json.message || json.error || "Unknown error");
  }
  return json;
}

export { getTriggerIcon, getTriggerProviderIcon, getAllTriggers, runTrigger };
