import { apiFetch } from "./base";
import { isDemoMode, mockService } from "./mock";

function getStoreIcon() {
  return "mdi-file-multiple";
}

async function getStore() {
  if (isDemoMode()) {
    return mockService.getStore();
  }
  return apiFetch("api/store");
}

export { getStoreIcon, getStore };

