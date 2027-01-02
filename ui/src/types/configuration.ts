import type { ItemsPerPageValue } from "./auth";
import type { EventBus } from "./events";

export interface ConfigurationParam {
  key: string;
  value: unknown;
}

export interface ConfigurationResource {
  id?: string;
  type?: string;
  name?: string;
  icon?: string;
  configuration?: Record<string, unknown>;
}

export interface TriggerResource extends ConfigurationResource {
  supportsSimulation?: boolean;
}

export interface ConfigurationRouteVm {
  $eventBus?: Pick<EventBus, "emit">;
}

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
  [key: string]: unknown;
}

export interface ServerInfo {
  configuration?: ServerConfiguration;
}

export interface StoreInfo {
  configuration?: {
    path?: string;
    [key: string]: unknown;
  };
}

export interface LogConfig {
  level: string;
}

export interface LogMessage {
  time: number;
  level: number;
  msg: string;
  component?: string;
  container?: string;
  [key: string]: unknown;
}

export interface AppInfos {
  name?: string;
  version?: string;
}
