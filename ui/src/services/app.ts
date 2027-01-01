import { apiFetch } from "./base";
import { isDemoMode, mockService } from "./mock";

async function getAppInfos() {
  if (isDemoMode()) {
    return mockService.getAppInfos();
  }
  return apiFetch("api/app");
}

export { getAppInfos };

