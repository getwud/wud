import { apiFetch } from './base';
import { isDemoMode, mockService } from './mock';
import { UserItem, UserPreferences } from './user';

export interface ApiTokenItem {
  id: string;
  userId: string;
  name: string;
  scopes: ('read' | 'write')[];
  expiresAt?: string | null;
  createdAt?: string | null;
  lastUsedAt?: string | null;
}

export async function getProfile(): Promise<UserItem> {
  if (isDemoMode()) {
    return mockService.getProfile();
  }
  return apiFetch<UserItem>('api/profile', {
    checkOk: true,
    defaultError: (response) => `Failed to load profile: ${response.statusText}`,
  });
}

export async function updatePreferences(
  preferences: UserPreferences,
): Promise<UserItem> {
  if (isDemoMode()) {
    return mockService.updatePreferences(preferences);
  }
  return apiFetch<UserItem>('api/profile/preferences', {
    method: 'PUT',
    body: preferences,
    checkOk: true,
    defaultError: 'Failed to update preferences',
  });
}

export async function updatePassword(
  currentPassword: string,
  newPassword: string,
  options?: { revokeTokens?: boolean },
): Promise<{ message: string }> {
  if (isDemoMode()) {
    return mockService.updatePassword(currentPassword, newPassword, options);
  }
  const body: { currentPassword: string; newPassword: string; revokeTokens?: boolean } = {
    currentPassword,
    newPassword,
  };
  if (options?.revokeTokens !== undefined) {
    body.revokeTokens = options.revokeTokens;
  }
  return apiFetch<{ message: string }>('api/profile/password', {
    method: 'PUT',
    body,
    checkOk: true,
    defaultError: 'Failed to update password',
  });
}

export async function revokeOtherSessions(): Promise<{ message: string; revokedCount: number }> {
  if (isDemoMode()) {
    return mockService.revokeOtherSessions();
  }
  return apiFetch<{ message: string; revokedCount: number }>('api/profile/sessions/revoke', {
    method: 'POST',
    checkOk: true,
    defaultError: 'Failed to revoke other sessions',
  });
}

export async function listTokens(): Promise<ApiTokenItem[]> {
  if (isDemoMode()) {
    return mockService.listTokens();
  }
  return apiFetch<ApiTokenItem[]>('api/profile/tokens', {
    checkOk: true,
    defaultError: (response) => `Failed to load API tokens: ${response.statusText}`,
  });
}

export async function createToken(data: {
  name: string;
  scopes: ('read' | 'write')[];
  expiresAt?: string | null;
}): Promise<{ token: ApiTokenItem; rawSecret: string }> {
  if (isDemoMode()) {
    return mockService.createToken(data);
  }
  return apiFetch<{ token: ApiTokenItem; rawSecret: string }>('api/profile/tokens', {
    method: 'POST',
    body: data,
    checkOk: true,
    defaultError: 'Failed to create token',
  });
}

export async function deleteToken(id: string): Promise<void> {
  if (isDemoMode()) {
    return mockService.deleteToken(id);
  }
  return apiFetch<void>(`api/profile/tokens/${id}`, {
    method: 'DELETE',
    checkOk: true,
    parseJson: false,
    defaultError: 'Failed to revoke token',
  });
}
