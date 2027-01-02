import { apiFetch } from "./base";
import { isDemoMode, mockService } from "./mock";
import type { ConfigurationResource } from "@/types";

function getWatcherIcon(): string {
  return "mdi-update";
}

async function getAllWatchers(): Promise<ConfigurationResource[]> {
  if (isDemoMode()) {
    return mockService.getAllWatchers();
  }
  return apiFetch<ConfigurationResource[]>("api/watchers");
}

export { getWatcherIcon, getAllWatchers };

