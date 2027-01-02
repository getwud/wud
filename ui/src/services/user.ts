import { apiFetch } from './base';
import { ThemePreference } from './theme';
import { isDemoMode, mockService } from './mock';

export type ItemsPerPageValue = 10 | 25 | 50 | 100 | -1;

export interface UserPreferences {
  theme?: ThemePreference;
  itemsPerPage?: ItemsPerPageValue;
  [key: string]: any;
}

export interface UserItem {
  id: string;
  username: string;
  role: 'admin' | 'rw' | 'ro';
  provider: 'local' | 'oidc';
  preferences?: UserPreferences;
  createdAt?: string;
  updatedAt?: string;
}

export async function listUsers(): Promise<UserItem[]> {
  if (isDemoMode()) {
    return mockService.listUsers();
  }
  return apiFetch<UserItem[]>('api/users', {
    checkOk: true,
    defaultError: (response) => `Failed to load users: ${response.statusText}`,
  });
}

export async function createUser(data: {
  username: string;
  password?: string;
  role: 'admin' | 'rw' | 'ro';
}): Promise<UserItem> {
  if (isDemoMode()) {
    return mockService.createUser(data);
  }
  return apiFetch<UserItem>('api/users', {
    method: 'POST',
    body: data,
    checkOk: true,
    defaultError: 'Failed to create user',
  });
}

export async function updateUser(
  id: string,
  data: { role?: 'admin' | 'rw' | 'ro'; password?: string; revokeTokens?: boolean },
): Promise<UserItem> {
  if (isDemoMode()) {
    return mockService.updateUser(id, data);
  }
  return apiFetch<UserItem>(`api/users/${id}`, {
    method: 'PUT',
    body: data,
    checkOk: true,
    defaultError: 'Failed to update user',
  });
}

export async function revokeUserTokens(
  id: string,
): Promise<{ message: string; revokedCount: number }> {
  if (isDemoMode()) {
    return mockService.revokeUserTokens(id);
  }
  return apiFetch<{ message: string; revokedCount: number }>(`api/users/${id}/tokens`, {
    method: 'DELETE',
    checkOk: true,
    defaultError: 'Failed to revoke user API tokens',
  });
}

export async function deleteUser(id: string): Promise<void> {
  if (isDemoMode()) {
    return mockService.deleteUser(id);
  }
  return apiFetch<void>(`api/users/${id}`, {
    method: 'DELETE',
    checkOk: true,
    parseJson: false,
    defaultError: 'Failed to delete user',
  });
}

export function getUserIcon(): string {
  return 'mdi-account-group';
}
