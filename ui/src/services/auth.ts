/**
 * Authentication service.
 */
import { apiFetch, url } from "./base";
import { isDemoMode, mockService } from "./mock";

// Current logged user
let user = undefined;

/**
 * Get auth strategies.
 * @returns {Promise<any>}
 */
async function getStrategies() {
  if (isDemoMode()) {
    return mockService.getStrategies();
  }
  return apiFetch("auth/strategies", {
    checkOk: true,
    defaultError: (response) => `Server returned HTTP ${response.status}`,
  });
}

/**
 * Get current user.
 * @returns {Promise<*>}
 */
async function getUser() {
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
      user = await response.json();
      return user;
    } else {
      user = undefined;
      return undefined;
    }
  } catch (e) {
    user = undefined;
    return undefined;
  }
}

/**
 * Perform auth Basic.
 * @param username
 * @param password
 * @returns {Promise<*>}
 */
async function loginBasic(username, password) {
  if (isDemoMode()) {
    user = await mockService.loginBasic(username, password);
    return user;
  }
  const base64 = btoa(`${username}:${password}`);
  user = await apiFetch("auth/login", {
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
 * @param name
 * @param nextPath
 * @returns {Promise<*>}
 */
async function getOidcRedirection(name, nextPath?: string) {
  if (isDemoMode()) {
    return mockService.getOidcRedirection(name, nextPath);
  }
  const query = nextPath ? `?next=${encodeURIComponent(nextPath)}` : "";
  return apiFetch(`auth/oidc/${name}/redirect${query}`, {
    checkOk: true,
    defaultError: (response) => `Server returned HTTP ${response.status}`,
  });
}

/**
 * Logout current user.
 * @returns {Promise<any>}
 */
async function logout() {
  if (isDemoMode()) {
    user = undefined;
    return mockService.logout();
  }
  const result = await apiFetch("auth/logout", {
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
