import { apiFetch } from "./base";
import { isDemoMode, mockService } from "./mock";
import type { ServerConfiguration, ServerInfo } from "@/types";

export type { ServerConfiguration, ServerInfo };

function getServerIcon(): string {
  return "mdi-connection";
}

async function getServer(): Promise<ServerInfo> {
  if (isDemoMode()) {
    return mockService.getServer();
  }
  return apiFetch<ServerInfo>("api/server");
}

export { getServerIcon, getServer };

