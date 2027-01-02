import { apiFetch } from "./base";
import { isDemoMode, mockService } from "./mock";
import type { StoreInfo } from "@/types";

function getStoreIcon(): string {
  return "mdi-file-multiple";
}

async function getStore(): Promise<StoreInfo> {
  if (isDemoMode()) {
    return mockService.getStore();
  }
  return apiFetch<StoreInfo>("api/store");
}

export { getStoreIcon, getStore };

