import { apiFetch, url } from "./base";
import { isDemoMode, mockService } from "./mock";
import type {
  Container,
  ContainerTriggerBatchRunRequest,
  ContainerTriggerItem,
  ContainerTriggerRunRequest,
  SnoozeContainerPayload,
  TriggerRunResult,
} from "@/types";

function getContainerIcon(): string {
  return "mdi-docker";
}

async function getAllContainers(): Promise<Container[]> {
  if (isDemoMode()) {
    return mockService.getAllContainers();
  }
  return apiFetch<Container[]>("api/containers");
}

async function refreshAllContainers(): Promise<Container[]> {
  if (isDemoMode()) {
    return mockService.refreshAllContainers();
  }
  return apiFetch<Container[]>("api/containers/watch?async=true", { method: "POST" });
}

async function refreshContainer(containerId: string): Promise<Container | undefined> {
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
  return response.json() as Promise<Container>;
}

async function deleteContainer(
  containerId: string,
): Promise<Response | { ok: boolean; status: number }> {
  if (isDemoMode()) {
    return mockService.deleteContainer(containerId);
  }
  return fetch(url(`api/containers/${containerId}`), { method: "DELETE", credentials: "include" });
}

async function getContainerTriggers(containerId: string): Promise<ContainerTriggerItem[]> {
  if (isDemoMode()) {
    return mockService.getContainerTriggers(containerId);
  }
  return apiFetch<ContainerTriggerItem[]>(`api/containers/${containerId}/triggers`);
}

async function runTrigger({
  containerId,
  triggerType,
  triggerName,
  overrideCooldown,
}: ContainerTriggerRunRequest): Promise<TriggerRunResult> {
  if (isDemoMode()) {
    return mockService.runContainerTrigger({ containerId, triggerType, triggerName, overrideCooldown });
  }
  const query = overrideCooldown ? "?overrideCooldown=true" : "";
  return apiFetch<TriggerRunResult>(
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
}: ContainerTriggerBatchRunRequest): Promise<TriggerRunResult> {
  if (isDemoMode()) {
    return mockService.runContainerTriggerBatch({ containerIds, triggerType, triggerName, overrideCooldown });
  }
  return apiFetch<TriggerRunResult>(`api/containers/triggers/${triggerType}/${triggerName}`, {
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
  { version, until }: SnoozeContainerPayload = {},
): Promise<Container> {
  if (isDemoMode()) {
    return mockService.snoozeContainer(containerId, { version, until });
  }
  return apiFetch<Container>(`api/containers/${containerId}/snooze`, {
    method: "POST",
    body: { version, until },
    checkOk: true,
  });
}

async function unsnoozeContainer(containerId: string): Promise<Container> {
  if (isDemoMode()) {
    return mockService.unsnoozeContainer(containerId);
  }
  return apiFetch<Container>(`api/containers/${containerId}/snooze`, {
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
