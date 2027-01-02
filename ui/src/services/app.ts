import { apiFetch } from "./base";
import { isDemoMode, mockService } from "./mock";
import type { AppInfos } from "@/types";

async function getAppInfos(): Promise<AppInfos> {
  if (isDemoMode()) {
    return mockService.getAppInfos();
  }
  return apiFetch<AppInfos>("api/app");
}

export { getAppInfos };

