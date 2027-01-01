export interface DemoUserOption {
  username: string;
  role: "admin" | "rw" | "ro";
  label: string;
  icon: string;
  color: string;
  iconColor?: string;
}

export const DEMO_USERS: readonly DemoUserOption[] = [
  {
    username: "homelab-admin",
    role: "admin",
    label: "Admin",
    icon: "mdi-shield-crown-outline",
    color: "error",
    iconColor: "error",
  },
  {
    username: "developer",
    role: "rw",
    label: "Read/Write",
    icon: "mdi-pencil-outline",
    color: "primary",
    iconColor: "primary",
  },
  {
    username: "viewer-oidc",
    role: "ro",
    label: "Read-Only",
    icon: "mdi-eye-outline",
    color: "grey-darken-1",
  },
];

export function getRoleColor(role?: string): string {
  switch (role) {
    case "admin":
      return "error";
    case "rw":
      return "primary";
    case "ro":
    default:
      return "grey-darken-2";
  }
}

export function formatRole(role?: string): string {
  switch (role) {
    case "admin":
      return "Admin";
    case "rw":
      return "Read/Write";
    case "ro":
    default:
      return "Read-Only";
  }
}

export function formatLocaleDate(dateStr?: string | null): string {
  if (!dateStr) return "N/A";
  try {
    return new Date(dateStr).toLocaleString();
  } catch {
    return dateStr;
  }
}
