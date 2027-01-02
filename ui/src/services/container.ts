import { apiFetch, url } from "./base";
import { isDemoMode, mockService } from "./mock";

function getContainerIcon() {
  return "mdi-docker";
}

async function getAllContainers() {
  if (isDemoMode()) {
    return mockService.getAllContainers();
  }
  return apiFetch("api/containers");
}

async function refreshAllContainers() {
  if (isDemoMode()) {
    return mockService.refreshAllContainers();
  }
  return apiFetch("api/containers/watch?async=true", { method: "POST" });
}

async function refreshContainer(containerId) {
  if (isDemoMode()) {
    return mockService.refreshContainer(containerId);
  }
  const response = await fetch(url(`api/containers/${containerId}/watch`), {
    method: "POST",
    credentials: "include",
  });
  if (response.status === 404) {
    return undefined;
  }
  return response.json();
}

async function deleteContainer(containerId) {
  if (isDemoMode()) {
    return mockService.deleteContainer(containerId);
  }
  return fetch(url(`api/containers/${containerId}`), { method: "DELETE", credentials: "include" });
}

async function getContainerTriggers(containerId) {
  if (isDemoMode()) {
    return mockService.getContainerTriggers(containerId);
  }
  return apiFetch(`api/containers/${containerId}/triggers`);
}

async function runTrigger({
  containerId,
  triggerType,
  triggerName,
  overrideCooldown,
}: {
  containerId: string;
  triggerType: string;
  triggerName: string;
  overrideCooldown?: boolean;
}) {
  if (isDemoMode()) {
    return mockService.runContainerTrigger({ containerId, triggerType, triggerName, overrideCooldown });
  }
  const query = overrideCooldown ? "?overrideCooldown=true" : "";
  return apiFetch(
    `api/containers/${containerId}/triggers/${triggerType}/${triggerName}${query}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: overrideCooldown !== undefined ? { overrideCooldown } : undefined,
      checkOk: true,
    },
  );
}

async function runTriggerBatch({
  containerIds,
  triggerType,
  triggerName,
  overrideCooldown,
}: {
  containerIds: string[];
  triggerType: string;
  triggerName: string;
  overrideCooldown?: boolean;
}) {
  if (isDemoMode()) {
    return mockService.runContainerTriggerBatch({ containerIds, triggerType, triggerName, overrideCooldown });
  }
  return apiFetch(`api/containers/triggers/${triggerType}/${triggerName}`, {
    method: "POST",
    body: {
      containers: containerIds,
      ...(overrideCooldown !== undefined ? { overrideCooldown } : {}),
    },
    checkOk: true,
  });
}

async function snoozeContainer(
  containerId: string,
  { version, until }: { version?: string; until?: number } = {},
) {
  if (isDemoMode()) {
    return mockService.snoozeContainer(containerId, { version, until });
  }
  return apiFetch(`api/containers/${containerId}/snooze`, {
    method: "POST",
    body: { version, until },
    checkOk: true,
  });
}

async function unsnoozeContainer(containerId: string) {
  if (isDemoMode()) {
    return mockService.unsnoozeContainer(containerId);
  }
  return apiFetch(`api/containers/${containerId}/snooze`, {
    method: "DELETE",
    checkOk: true,
  });
}

export {
  getContainerIcon,
  getAllContainers,
  refreshAllContainers,
  refreshContainer,
  deleteContainer,
  snoozeContainer,
  unsnoozeContainer,
  getContainerTriggers,
  runTrigger,
  runTriggerBatch,
};
