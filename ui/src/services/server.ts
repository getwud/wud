import { url } from "./base";
import { isDemoMode, mockService } from "./mock";
import { ItemsPerPageValue } from "./user";

export interface ServerConfiguration {
  port?: number;
  basepath?: string;
  cors?: {
    enabled?: boolean;
    origin?: string;
    methods?: string;
  };
  feature?: {
    delete?: boolean;
  };
  ui?: {
    itemsperpage?: ItemsPerPageValue;
  };
  [key: string]: any;
}

export interface ServerInfo {
  configuration?: ServerConfiguration;
}

function getServerIcon() {
  return "mdi-connection";
}

async function getServer(): Promise<ServerInfo> {
  if (isDemoMode()) {
    return mockService.getServer();
  }
  const response = await fetch(url("api/server"), { credentials: "include" });
  return response.json();
}

export { getServerIcon, getServer };

