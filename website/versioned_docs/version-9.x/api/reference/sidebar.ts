import type { SidebarsConfig } from "@docusaurus/plugin-content-docs";

const sidebar: SidebarsConfig = {
  apisidebar: [
    {
      type: "doc",
      id: "api/reference/wud-rest-api",
    },
    {
      type: "category",
      label: "Authentication",
      link: {
        type: "doc",
        id: "api/reference/authentication",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/get-strategies",
          label: "Get authentication strategies",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/login",
          label: "Login user",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/reference/logout",
          label: "Logout user",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/reference/get-user",
          label: "Get current user",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/get-authentications",
          label: "Get all authentication providers",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/get-authentication",
          label: "Get specific authentication provider",
          className: "api-method get",
        },
      ],
    },
    {
      type: "category",
      label: "Containers",
      link: {
        type: "doc",
        id: "api/reference/containers",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/get-containers",
          label: "Get all containers",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/watch-containers",
          label: "Watch all containers",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/reference/run-trigger-for-containers",
          label: "Run a trigger once for a batch of containers",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/reference/get-container",
          label: "Get container by ID",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/delete-container",
          label: "Delete container",
          className: "api-method delete",
        },
        {
          type: "doc",
          id: "api/reference/get-container-history",
          label: "Get container check and update history",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/watch-container",
          label: "Watch a specific container",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/reference/snooze-container",
          label: "Snooze update for a container",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/reference/unsnooze-container",
          label: "Unsnooze update for a container",
          className: "api-method delete",
        },
        {
          type: "doc",
          id: "api/reference/get-container-triggers",
          label: "Get triggers for a container",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/run-trigger-for-container",
          label: "Run a specific trigger on a container",
          className: "api-method post",
        },
      ],
    },
    {
      type: "category",
      label: "Triggers",
      link: {
        type: "doc",
        id: "api/reference/triggers",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/get-triggers",
          label: "Get all triggers",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/get-trigger",
          label: "Get specific trigger",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/run-trigger",
          label: "Run specific trigger",
          className: "api-method post",
        },
      ],
    },
    {
      type: "category",
      label: "Watchers",
      link: {
        type: "doc",
        id: "api/reference/watchers",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/get-watchers",
          label: "Get all watchers",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/get-watcher",
          label: "Get specific watcher",
          className: "api-method get",
        },
      ],
    },
    {
      type: "category",
      label: "Registries",
      link: {
        type: "doc",
        id: "api/reference/registries",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/get-registries",
          label: "Get all registries",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/get-registry",
          label: "Get specific registry",
          className: "api-method get",
        },
      ],
    },
    {
      type: "category",
      label: "App",
      link: {
        type: "doc",
        id: "api/reference/app",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/get-app-infos",
          label: "Get application info",
          className: "api-method get",
        },
      ],
    },
    {
      type: "category",
      label: "Server",
      link: {
        type: "doc",
        id: "api/reference/server",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/get-server",
          label: "Get server configuration",
          className: "api-method get",
        },
      ],
    },
    {
      type: "category",
      label: "Store",
      link: {
        type: "doc",
        id: "api/reference/store",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/get-store",
          label: "Get store configuration",
          className: "api-method get",
        },
      ],
    },
    {
      type: "category",
      label: "Logs",
      link: {
        type: "doc",
        id: "api/reference/logs",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/get-log",
          label: "Get logs",
          className: "api-method get",
        },
      ],
    },
    {
      type: "category",
      label: "Events",
      link: {
        type: "doc",
        id: "api/reference/events",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/get-events",
          label: "Subscribe to Server-Sent Events (SSE)",
          className: "api-method get",
        },
      ],
    },
    {
      type: "category",
      label: "Profile",
      link: {
        type: "doc",
        id: "api/reference/profile",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/update-profile-preferences",
          label: "Update current user preferences",
          className: "api-method put",
        },
        {
          type: "doc",
          id: "api/reference/update-profile-password",
          label: "Change current user password",
          className: "api-method put",
        },
        {
          type: "doc",
          id: "api/reference/revoke-profile-sessions",
          label: "Revoke active sessions for the current user",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/reference/list-profile-tokens",
          label: "List personal API tokens for the current user",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/create-profile-token",
          label: "Create a personal API token",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/reference/delete-profile-token",
          label: "Revoke a personal API token",
          className: "api-method delete",
        },
      ],
    },
    {
      type: "category",
      label: "Users",
      link: {
        type: "doc",
        id: "api/reference/users",
      },
      items: [
        {
          type: "doc",
          id: "api/reference/list-users",
          label: "List all user accounts (Admin only)",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/reference/create-user",
          label: "Create a local user account (Admin only)",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/reference/update-user",
          label: "Update a user account (Admin only)",
          className: "api-method put",
        },
        {
          type: "doc",
          id: "api/reference/delete-user",
          label: "Delete a user account (Admin only)",
          className: "api-method delete",
        },
        {
          type: "doc",
          id: "api/reference/revoke-user-tokens",
          label: "Revoke all API tokens for a user (Admin only)",
          className: "api-method delete",
        },
      ],
    },
    {
      type: "category",
      label: "UNTAGGED",
      items: [
        {
          type: "doc",
          id: "api/reference/receive-registry-push-notifications",
          label: "Receive registry push notifications",
          className: "api-method post",
        },
      ],
    },
  ],
};

export default sidebar.apisidebar;
