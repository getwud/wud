import { computed, ref } from "vue";
import { getUser } from "@/services/auth";
import type { UserItem } from "@/services/user";

export const currentUserRef = ref<UserItem | null>(null);

let currentUserPromise: Promise<UserItem | null> | null = null;
let requestEpoch = 0;

/**
 * Set the shared authenticated user state across the application.
 */
export function setCurrentUser(user: UserItem | null | undefined): void {
  requestEpoch += 1;
  currentUserPromise = null;
  currentUserRef.value = user ?? null;
}

/**
 * Fetch and cache the current user once across concurrent callers.
 * Deduplicates in-flight GET /auth/user requests so multiple mounted components
 * trigger at most one network call.
 */
export async function ensureCurrentUser(): Promise<UserItem | null> {
  if (currentUserRef.value !== null) {
    return currentUserRef.value;
  }
  if (currentUserPromise !== null) {
    return currentUserPromise;
  }
  const epoch = requestEpoch;
  currentUserPromise = Promise.resolve(getUser())
    .then((user) => {
      const normalized = (user as UserItem | null | undefined) ?? null;
      if (epoch === requestEpoch) {
        currentUserRef.value = normalized;
        return normalized;
      }
      return currentUserRef.value;
    })
    .catch(() => null)
    .finally(() => {
      if (epoch === requestEpoch) {
        currentUserPromise = null;
      }
    });
  return currentUserPromise;
}

/**
 * Reset module-level composable state (intended for unit tests).
 */
export function resetCurrentUserState(): void {
  requestEpoch += 1;
  currentUserRef.value = null;
  currentUserPromise = null;
}

/**
 * Shared reactive current-user and RBAC composable.
 */
export function useCurrentUser() {
  const isAdmin = computed<boolean>(
    () => currentUserRef.value?.role === "admin",
  );

  const canWrite = computed<boolean>(() => {
    if (!currentUserRef.value) {
      return true;
    }
    return (
      currentUserRef.value.role === "admin" ||
      currentUserRef.value.role === "rw"
    );
  });

  return {
    currentUser: currentUserRef,
    isAdmin,
    canWrite,
    setCurrentUser,
    ensureCurrentUser,
    resetCurrentUserState,
  };
}
