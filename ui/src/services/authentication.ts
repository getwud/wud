import { apiFetch } from "./base";
import { isDemoMode, mockService } from "./mock";
import type { ConfigurationResource } from "@/types";

function getAuthenticationIcon(): string {
  return "mdi-lock";
}

async function getAllAuthentications(): Promise<ConfigurationResource[]> {
  if (isDemoMode()) {
    return mockService.getAllAuthentications();
  }
  return apiFetch<ConfigurationResource[]>("api/authentications");
}

export { getAuthenticationIcon, getAllAuthentications };

