export type UserRole = "admin" | "rw" | "ro";

export type UserProvider = "local" | "oidc";

export type ThemePreference = "light" | "dark" | "system";

export type ItemsPerPageValue = 10 | 25 | 50 | 100 | -1;

export interface UserPreferences {
  theme?: ThemePreference;
  itemsPerPage?: ItemsPerPageValue;
  [key: string]: unknown;
}

export interface User {
  id: string;
  username: string;
  role: UserRole;
  provider: UserProvider;
  preferences?: UserPreferences;
  createdAt?: string;
  updatedAt?: string;
}

export interface AuthStrategy {
  type: string;
  name: string;
  redirect?: boolean;
  [key: string]: unknown;
}

export type ApiTokenScope = "read" | "write";

export interface ApiToken {
  id: string;
  userId: string;
  name: string;
  scopes: ApiTokenScope[];
  expiresAt?: string | null;
  createdAt?: string | null;
  lastUsedAt?: string | null;
}

export interface CreateUserPayload {
  username: string;
  password?: string;
  role: UserRole;
}

export interface UpdateUserPayload {
  role?: UserRole;
  password?: string;
  revokeTokens?: boolean;
}

export interface CreateTokenPayload {
  name: string;
  scopes: ApiTokenScope[];
  expiresAt?: string | null;
}

export interface LogoutResult {
  success?: boolean;
  logoutUrl?: string;
}

export interface OidcRedirectResult {
  url?: string;
  error?: string;
}
