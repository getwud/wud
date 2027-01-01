import type { NavigationGuardNext } from "vue-router";

export interface ConfigurationParam {
  key: string;
  value: unknown;
}

export interface ConfigurationResourceItem {
  id?: string;
  type?: string;
  name?: string;
  icon?: string;
  configuration?: Record<string, unknown>;
}

export interface TriggerResourceItem extends ConfigurationResourceItem {
  supportsSimulation?: boolean;
}

export interface ConfigurationRouteVm {
  $eventBus?: {
    emit: (event: string, ...args: unknown[]) => void;
  };
}

export function sortConfigurationItems<T extends ConfigurationResourceItem>(
  items: T[],
): T[] {
  return [...items].sort((a, b) =>
    (a.id || a.name || "").localeCompare(b.id || b.name || ""),
  );
}

export async function loadConfigurationRoute<
  T extends ConfigurationResourceItem,
  VM extends ConfigurationRouteVm,
>(
  loader: () => Promise<T[]>,
  resourcePlural: string,
  next: NavigationGuardNext,
  assign: (vm: VM, items: T[]) => void,
): Promise<void> {
  try {
    const items = await loader();
    next((vm) => {
      assign(vm as unknown as VM, items);
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    next((vm) => {
      (vm as unknown as ConfigurationRouteVm).$eventBus?.emit(
        "notify",
        `Error when trying to load the ${resourcePlural} (${message})`,
        "error",
      );
    });
  }
}

export function flattenConfiguration(
  configObj: unknown,
  prefix = "",
): ConfigurationParam[] {
  if (!configObj || typeof configObj !== "object" || Array.isArray(configObj)) {
    return [];
  }
  const record = configObj as Record<string, unknown>;
  const items: ConfigurationParam[] = [];
  for (const key of Object.keys(record)) {
    const val = record[key];
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (val !== null && typeof val === "object" && !Array.isArray(val)) {
      if (Object.keys(val).length === 0) {
        items.push({ key: fullKey, value: null });
      } else {
        items.push(...flattenConfiguration(val, fullKey));
      }
    } else {
      items.push({ key: fullKey, value: val });
    }
  }
  return items.sort((a, b) => a.key.localeCompare(b.key));
}
