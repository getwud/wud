import { computed, getCurrentInstance, ref } from "vue";
import { updatePreferences } from "@/services/profile";
import { getServer, ServerConfiguration } from "@/services/server";
import { ItemsPerPageValue, UserItem } from "@/services/user";

export const VALID_ITEMS_PER_PAGE = [10, 25, 50, 100, -1] as const;
const DEFAULT_ITEMS_PER_PAGE: ItemsPerPageValue = 10;

const serverConfigRef = ref<ServerConfiguration | null>(null);
const currentUserRef = ref<UserItem | null>(null);
let serverConfigPromise: Promise<ServerConfiguration | null> | null = null;

/**
 * Type guard verifying that a value is a supported items-per-page option.
 */
export function isValidItemsPerPage(val: unknown): val is ItemsPerPageValue {
  return (
    typeof val === "number" &&
    (VALID_ITEMS_PER_PAGE as readonly number[]).includes(val)
  );
}

/**
 * Set the shared server configuration used as fallback for table pagination.
 */
export function setServerConfig(config: ServerConfiguration | null): void {
  serverConfigRef.value = config;
}

/**
 * Set the shared authenticated user state used for user-level table pagination preference.
 */
export function setCurrentUser(user: UserItem | null): void {
  currentUserRef.value = user;
}

/**
 * Fetch and cache server configuration once across concurrent callers.
 */
export async function ensureServerConfig(): Promise<ServerConfiguration | null> {
  if (serverConfigRef.value !== null) {
    return serverConfigRef.value;
  }
  if (serverConfigPromise !== null) {
    return serverConfigPromise;
  }
  serverConfigPromise = getServer()
    .then((server) => {
      const config = server?.configuration ?? null;
      serverConfigRef.value = config;
      return config;
    })
    .catch(() => null)
    .finally(() => {
      serverConfigPromise = null;
    });
  return serverConfigPromise;
}

/**
 * Reset module-level composable state (intended for unit tests).
 */
export function resetItemsPerPageState(): void {
  serverConfigRef.value = null;
  currentUserRef.value = null;
  serverConfigPromise = null;
}

/**
 * Unified reactive itemsPerPage composable shared by all data-table views.
 * Precedence: user preference > server configuration > default (10).
 */
export function useItemsPerPage() {
  const instance = getCurrentInstance();

  const itemsPerPage = computed<ItemsPerPageValue>({
    get() {
      const userPref = currentUserRef.value?.preferences?.itemsPerPage;
      if (isValidItemsPerPage(userPref)) {
        return userPref;
      }

      const globalServerConfig = instance?.appContext?.config?.globalProperties
        ?.$serverConfig as ServerConfiguration | undefined;
      const serverDefault =
        serverConfigRef.value?.ui?.itemsperpage ??
        globalServerConfig?.ui?.itemsperpage;
      if (isValidItemsPerPage(serverDefault)) {
        return serverDefault;
      }

      return DEFAULT_ITEMS_PER_PAGE;
    },
    set(val: ItemsPerPageValue) {
      if (!isValidItemsPerPage(val)) {
        return;
      }

      const previousUser = currentUserRef.value;
      const previousPreferences = previousUser?.preferences
        ? { ...previousUser.preferences }
        : undefined;

      if (currentUserRef.value) {
        currentUserRef.value = {
          ...currentUserRef.value,
          preferences: {
            ...(currentUserRef.value.preferences ?? {}),
            itemsPerPage: val,
          },
        };
      }

      updatePreferences({ itemsPerPage: val })
        .then((updatedUser) => {
          if (updatedUser) {
            setCurrentUser(updatedUser);
          }
        })
        .catch(() => {
          if (previousUser) {
            currentUserRef.value = {
              ...previousUser,
              preferences: previousPreferences,
            };
          }
        });
    },
  });

  return { itemsPerPage };
}
