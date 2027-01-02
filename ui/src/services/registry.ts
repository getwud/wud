import { apiFetch, ProviderIconItem, resolveProviderIcon } from "./base";
import { isDemoMode, mockService } from "./mock";
import type { ConfigurationResource } from "@/types";

const DEFAULT_REGISTRY_ICON = "si-linuxcontainers";

const REGISTRY_PROVIDER_ICONS: Record<string, string> = {
  acr: "si-microsoftazure",
  custom: "si-opencontainersinitiative",
  dhi: "si-docker",
  ecr: "si-amazonaws",
  elastic: "si-elastic",
  forgejo: "si-forgejo",
  gcr: "si-googlecloud",
  ghcr: "si-github",
  gitea: "si-gitea",
  gitlab: "si-gitlab",
  hub: "si-docker",
  lscr: "si-linuxserver",
  quay: "si-redhat",
  trueforge: "si-linuxcontainers",
};

let registriesCache: ProviderIconItem[] = [];

/**
 * Get registry component icon.
 * @returns {string}
 */
function getRegistryIcon(): string {
  return "mdi-database-search";
}

/**
 * Get registry provider icon (acr, ecr...).
 * @param provider
 * @param registryItem
 * @returns {string}
 */
function getRegistryProviderIcon(provider: string, registryItem?: ProviderIconItem): string {
  return resolveProviderIcon(provider, REGISTRY_PROVIDER_ICONS, DEFAULT_REGISTRY_ICON, {
    item: registryItem,
    cache: registriesCache,
  });
}

/**
 * get all registries.
 */
async function getAllRegistries(): Promise<ConfigurationResource[]> {
  const data = isDemoMode()
    ? await mockService.getAllRegistries()
    : await apiFetch<ConfigurationResource[]>("api/registries");
  registriesCache = Array.isArray(data) ? data : [];
  return data;
}

export { getRegistryIcon, getRegistryProviderIcon, getAllRegistries };
