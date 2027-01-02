/**
 * Authentication service.
 */
import { apiFetch, url } from "./base";
import { isDemoMode, mockService } from "./mock";
import type {
  AuthStrategy,
  LogoutResult,
  OidcRedirectResult,
  User,
} from "@/types";

// Current logged user
let user: User | undefined = undefined;

/**
 * Get auth strategies.
 */
async function getStrategies(): Promise<AuthStrategy[]> {
  if (isDemoMode()) {
    return mockService.getStrategies();
  }
  return apiFetch<AuthStrategy[]>("auth/strategies", {
    checkOk: true,
    defaultError: (response) => `Server returned HTTP ${response.status}`,
  });
}

/**
 * Get current user.
 */
async function getUser(): Promise<User | undefined> {
  if (isDemoMode()) {
    user = await mockService.getUser();
    return user;
  }
  try {
    const response = await fetch(url("auth/user"), {
      redirect: "manual",
      credentials: "include",
    });
    if (response.ok) {
      user = (await response.json()) as User;
      return user;
    } else {
      user = undefined;
      return undefined;
    }
  } catch {
    user = undefined;
    return undefined;
  }
}

/**
 * Perform auth Basic.
 */
async function loginBasic(username: string, password: string): Promise<User> {
  if (isDemoMode()) {
    user = await mockService.loginBasic(username, password);
    return user;
  }
  const base64 = btoa(`${username}:${password}`);
  user = await apiFetch<User>("auth/login", {
    method: "POST",
    headers: {
      Authorization: `Basic ${base64}`,
    },
    body: {
      username,
      password,
    },
  });
  return user;
}

/**
 * Get Oidc redirection url.
 */
async function getOidcRedirection(
  name: string,
  nextPath?: string,
): Promise<OidcRedirectResult> {
  if (isDemoMode()) {
    return mockService.getOidcRedirection(name, nextPath);
  }
  const query = nextPath ? `?next=${encodeURIComponent(nextPath)}` : "";
  return apiFetch<OidcRedirectResult>(`auth/oidc/${name}/redirect${query}`, {
    checkOk: true,
    defaultError: (response) => `Server returned HTTP ${response.status}`,
  });
}

/**
 * Logout current user.
 */
async function logout(): Promise<LogoutResult> {
  if (isDemoMode()) {
    user = undefined;
    return mockService.logout();
  }
  const result = await apiFetch<LogoutResult>("auth/logout", {
    method: "POST",
    redirect: "manual",
  });
  user = undefined;
  return result;
}

/**
 * Navigate browser to an external redirect URL (e.g. OIDC provider).
 * @param targetUrl
 */
function redirectTo(targetUrl: string) {
  window.location.href = targetUrl;
}

export { getStrategies, getUser, loginBasic, getOidcRedirection, logout, redirectTo };
