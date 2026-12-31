<template>
  <v-navigation-drawer
    app
    :rail="mini"
    :width="260"
    permanent
    :disable-route-watcher="true"
    color="surface"
    class="border-r modern-drawer"
  >
    <!-- Brand / Drawer Header -->
    <div class="drawer-header d-flex align-center px-3 pt-3 pb-1" :class="{ 'justify-center': mini }">
      <div v-if="!mini" class="d-flex align-center flex-grow-1 overflow-hidden">
        <v-avatar color="primary" variant="flat" size="32" class="font-weight-black text-white mr-2 elevation-1 flex-shrink-0">
          W
        </v-avatar>
        <div class="d-flex flex-column overflow-hidden">
          <span class="text-title-medium font-weight-black tracking-wide brand-title text-truncate">WUD</span>
        </div>
      </div>
      <v-btn
        :icon="mini ? 'mdi-menu' : 'mdi-chevron-left'"
        variant="text"
        density="comfortable"
        size="small"
        color="medium-emphasis"
        @click.stop="mini = !mini"
        :title="mini ? 'Expand sidebar' : 'Collapse sidebar'"
      ></v-btn>
    </div>

    <!-- Navigation List -->
    <v-list nav density="compact" class="px-2 pt-2 pb-3">
      <!-- Main section -->
      <v-list-item
        to="/"
        class="nav-item mb-1 rounded-lg"
        prepend-icon="mdi-home-variant-outline"
        color="primary"
      >
        <v-list-item-title class="font-weight-medium">Home</v-list-item-title>
        <v-tooltip activator="parent" location="right" v-if="mini">Home</v-tooltip>
      </v-list-item>

      <v-list-item
        to="/containers"
        class="nav-item mb-1 rounded-lg"
        :prepend-icon="containerIcon"
        color="primary"
      >
        <v-list-item-title class="font-weight-medium">Containers</v-list-item-title>
        <v-tooltip activator="parent" location="right" v-if="mini">Containers</v-tooltip>
      </v-list-item>

      <!-- Section Label: Monitoring (Admin only) -->
      <template v-if="isAdmin">
        <div v-if="!mini" class="section-label px-3 mt-4 mb-1 text-label-small text-medium-emphasis">
          Monitoring
        </div>
        <v-divider v-else class="my-3 mx-2 opacity-50" />

        <v-list-item
          to="/logs"
          class="nav-item mb-1 rounded-lg"
          :prepend-icon="logIcon"
          color="primary"
        >
          <v-list-item-title class="font-weight-medium">Logs</v-list-item-title>
          <v-tooltip activator="parent" location="right" v-if="mini">Logs</v-tooltip>
        </v-list-item>
      </template>

      <!-- Section Label: Configuration (Admin only) -->
      <template v-if="configurationItemsSorted.length > 0">
        <div v-if="!mini" class="section-label px-3 mt-4 mb-1 text-label-small text-medium-emphasis">
          Configuration
        </div>
        <v-divider v-else class="my-3 mx-2 opacity-50" />

        <!-- Configuration flattened items -->
        <v-list-item
          v-for="item in configurationItemsSorted"
          :key="item.to"
          :to="item.to"
          class="nav-item mb-1 rounded-lg"
          :prepend-icon="item.icon"
          color="primary"
        >
          <v-list-item-title class="font-weight-medium text-capitalize">
            {{ item.name }}
          </v-list-item-title>
          <v-tooltip activator="parent" location="right" v-if="mini">
            {{ item.name }}
          </v-tooltip>
        </v-list-item>
      </template>
    </v-list>

    <!-- Footer Append: Docs & User Profile / Theme Switcher -->
    <template v-slot:append>
      <div class="px-2 pb-2">
        <v-divider class="mb-2 opacity-50" />

        <!-- Documentation Link -->
        <div v-if="mini" class="d-flex justify-center mb-1">
          <v-btn
            icon="mdi-book-open-page-variant-outline"
            variant="text"
            density="comfortable"
            size="small"
            color="medium-emphasis"
            href="https://getwud.app/"
            target="_blank"
            class="rounded-lg"
          >
            <v-icon size="20">mdi-book-open-page-variant-outline</v-icon>
            <v-tooltip activator="parent" location="right">Documentation</v-tooltip>
          </v-btn>
        </div>
        <v-list-item
          v-else
          href="https://getwud.app/"
          target="_blank"
          rounded="lg"
          class="nav-item mb-1 text-medium-emphasis"
          prepend-icon="mdi-book-open-page-variant-outline"
          append-icon="mdi-open-in-new"
        >
          <v-list-item-title class="text-body-medium font-weight-medium">Documentation</v-list-item-title>
        </v-list-item>

        <!-- Sponsor Link -->
        <div v-if="mini" class="d-flex justify-center mb-1">
          <v-btn
            icon="mdi-heart"
            variant="text"
            density="comfortable"
            size="small"
            color="pink"
            href="https://github.com/sponsors/fmartinou"
            target="_blank"
            class="rounded-lg"
          >
            <v-icon size="20" color="pink">mdi-heart</v-icon>
            <v-tooltip activator="parent" location="right">Sponsor WUD</v-tooltip>
          </v-btn>
        </div>
        <v-list-item
          v-else
          href="https://github.com/sponsors/fmartinou"
          target="_blank"
          rounded="lg"
          class="nav-item mb-1 text-pink"
          prepend-icon="mdi-heart"
          append-icon="mdi-open-in-new"
        >
          <v-list-item-title class="text-body-medium font-weight-medium">Sponsor WUD</v-list-item-title>
        </v-list-item>

        <!-- User / Settings Menu -->
        <v-menu location="top end" offset="8" :close-on-content-click="false">
          <template v-slot:activator="{ props }">
            <div v-if="mini" v-bind="props" class="d-flex justify-center py-1 cursor-pointer">
              <v-avatar color="primary" variant="tonal" size="32" class="font-weight-bold text-body-small text-primary">
                {{ userInitial }}
              </v-avatar>
              <v-tooltip activator="parent" location="right">{{ userName }}</v-tooltip>
            </div>
            <v-list-item
              v-else
              v-bind="props"
              rounded="lg"
              class="nav-item user-item"
            >
              <template v-slot:prepend>
                <v-avatar color="primary" variant="tonal" size="30" class="font-weight-bold text-body-small text-primary mr-2">
                  {{ userInitial }}
                </v-avatar>
              </template>
              <v-list-item-title class="text-body-medium font-weight-bold text-truncate">
                {{ userName }}
              </v-list-item-title>
              <v-list-item-subtitle class="text-body-small text-medium-emphasis">
                {{ userSubtitle }}
              </v-list-item-subtitle>
              <template v-slot:append>
                <v-icon size="18" class="text-medium-emphasis">mdi-dots-vertical</v-icon>
              </template>
            </v-list-item>
          </template>

          <!-- Popover Card -->
          <v-card min-width="280" rounded="lg" elevation="4" class="pa-2 bg-surface border">
            <!-- User info header -->
            <div class="px-3 py-2 d-flex align-center">
              <v-avatar color="primary" variant="tonal" size="36" class="font-weight-bold text-primary mr-3">
                {{ userInitial }}
              </v-avatar>
              <div class="overflow-hidden">
                <div class="text-title-small font-weight-bold text-truncate">{{ userName }}</div>
                <div class="text-body-small text-medium-emphasis">{{ userSubtitle }}</div>
                <div v-if="userRole" class="mt-1">
                  <v-chip size="x-small" :color="roleColor" variant="flat" class="font-weight-bold text-uppercase">
                    {{ userRole }}
                  </v-chip>
                </div>
              </div>
            </div>

            <v-divider class="my-2 opacity-50" />

            <!-- Profile Item -->
            <v-list-item rounded="md" class="px-3" to="/profile">
              <template v-slot:prepend>
                <v-icon icon="mdi-account-circle-outline" class="mr-2" size="20" />
              </template>
              <v-list-item-title class="text-body-medium">My Profile</v-list-item-title>
            </v-list-item>

            <v-divider class="my-2 opacity-50" />

            <!-- Theme Item: light / dark / follow system -->
            <v-list-item rounded="md" class="px-3">
              <template v-slot:prepend>
                <v-icon icon="mdi-palette-outline" class="mr-2" size="20" />
              </template>
              <v-list-item-title class="text-body-medium">Theme</v-list-item-title>
              <template v-slot:append>
                <v-btn-toggle
                  :model-value="themePreference"
                  @update:model-value="setThemePreference"
                  mandatory
                  variant="text"
                  class="theme-toggle ml-6"
                >
                  <v-btn value="light" icon aria-label="Light theme">
                    <v-icon icon="mdi-weather-sunny" size="18" />
                    <v-tooltip activator="parent" location="top">Light</v-tooltip>
                  </v-btn>
                  <v-btn value="dark" icon aria-label="Dark theme">
                    <v-icon icon="mdi-weather-night" size="18" />
                    <v-tooltip activator="parent" location="top">Dark</v-tooltip>
                  </v-btn>
                  <v-btn value="system" icon aria-label="System theme">
                    <v-icon icon="mdi-monitor" size="18" />
                    <v-tooltip activator="parent" location="top">System</v-tooltip>
                  </v-btn>
                </v-btn-toggle>
              </template>
            </v-list-item>

            <!-- Demo Role Switcher -->
            <template v-if="isDemo">
              <v-divider class="my-2 opacity-50" />
              <div class="px-3 py-1 text-body-small font-weight-bold text-medium-emphasis d-flex align-center">
                <v-icon size="small" class="mr-1 text-primary">mdi-swap-horizontal-bold</v-icon>
                Switch Demo Role:
              </div>
              <v-list-item rounded="md" class="px-3" @click="switchDemoUser('homelab-admin')">
                <template v-slot:prepend>
                  <v-icon icon="mdi-shield-crown-outline" color="error" class="mr-2" size="18" />
                </template>
                <v-list-item-title class="text-body-small">
                  Admin <span class="text-medium-emphasis font-weight-light">(homelab-admin)</span>
                </v-list-item-title>
              </v-list-item>
              <v-list-item rounded="md" class="px-3" @click="switchDemoUser('developer')">
                <template v-slot:prepend>
                  <v-icon icon="mdi-pencil-outline" color="primary" class="mr-2" size="18" />
                </template>
                <v-list-item-title class="text-body-small">
                  Read/Write <span class="text-medium-emphasis font-weight-light">(developer)</span>
                </v-list-item-title>
              </v-list-item>
              <v-list-item rounded="md" class="px-3" @click="switchDemoUser('viewer-oidc')">
                <template v-slot:prepend>
                  <v-icon icon="mdi-eye-outline" class="mr-2 text-medium-emphasis" size="18" />
                </template>
                <v-list-item-title class="text-body-small">
                  Read-Only <span class="text-medium-emphasis font-weight-light">(viewer-oidc)</span>
                </v-list-item-title>
              </v-list-item>
            </template>

            <!-- Logout Item (hidden in demo mode) -->
            <template v-if="user && user.username !== 'anonymous' && !isDemo">
              <v-divider class="my-2 opacity-50" />
              <v-list-item rounded="md" class="px-3 text-error" @click="logout">
                <template v-slot:prepend>
                  <v-icon icon="mdi-logout" color="error" class="mr-2" size="20" />
                </template>
                <v-list-item-title class="text-body-medium font-weight-medium">Log out</v-list-item-title>
              </v-list-item>
            </template>
          </v-card>
        </v-menu>

        <!-- Version Info (Option 1: separate line at bottom) -->
        <div v-if="!mini && version" class="app-version text-body-small text-medium-emphasis text-center pt-2 font-weight-medium">
          WUD v{{ version }}
        </div>
      </div>
    </template>
  </v-navigation-drawer>
</template>

<script lang="ts">
import { ref, computed, onMounted, inject, defineComponent } from "vue";
import { useTheme } from "vuetify";
import { useRouter } from "vue-router";
import { getContainerIcon } from "@/services/container";
import { getRegistryIcon } from "@/services/registry";
import { getTriggerIcon } from "@/services/trigger";
import { getServerIcon } from "@/services/server";
import { getWatcherIcon } from "@/services/watcher";
import { getAuthenticationIcon } from "@/services/authentication";
import { getUserIcon } from "@/services/user";
import { updatePreferences } from "@/services/profile";
import { setCurrentUser } from "@/composables/useItemsPerPage";
import {
  applyThemePreference,
  getStoredThemePreference,
  isThemePreference,
  storeThemePreference,
  themePreference,
} from "@/services/theme";
import { getLogIcon } from "@/services/log";
import { logout } from "@/services/auth";
import { getAppInfos } from "@/services/app";
import { isDemoMode, mockService } from "@/services/mock";

export default defineComponent({
  props: {
    user: {
      type: Object,
      default: undefined,
    },
  },
  setup(props) {
    const theme = useTheme();
    const router = useRouter();
    const eventBus = inject("eventBus") as any;

    const mini = ref(true);
    themePreference.value = getStoredThemePreference();
    const version = ref("");

    const isAdmin = computed(() => Boolean(props.user && props.user.role === "admin"));

    const configurationItems = [
      {
        to: "/configuration/server",
        name: "server",
        icon: getServerIcon(),
        adminOnly: true,
      },
      {
        to: "/configuration/registries",
        name: "registries",
        icon: getRegistryIcon(),
        adminOnly: true,
      },
      {
        to: "/configuration/watchers",
        name: "watchers",
        icon: getWatcherIcon(),
        adminOnly: true,
      },
      {
        to: "/configuration/triggers",
        name: "triggers",
        icon: getTriggerIcon(),
        adminOnly: true,
      },
      {
        to: "/configuration/authentications",
        name: "auth",
        icon: getAuthenticationIcon(),
        adminOnly: true,
      },
      {
        to: "/configuration/users",
        name: "users",
        icon: getUserIcon(),
        adminOnly: true,
      },
    ];

    const configurationItemsSorted = computed(() => {
      return configurationItems.filter((item) => {
        if ((item as any).adminOnly) {
          return isAdmin.value;
        }
        return true;
      });
    });

    const setThemePreference = (value: unknown) => {
      if (!isThemePreference(value)) {
        return;
      }
      storeThemePreference(value);
      applyThemePreference(theme, value);
      if (props.user) {
        updatePreferences({ theme: value })
          .then((updatedUser) => {
            if (updatedUser) {
              setCurrentUser(updatedUser);
            }
          })
          .catch(() => {});
      }
    };

    const performLogout = async () => {
      try {
        const logoutResult = await logout();
        if (logoutResult && logoutResult.logoutUrl) {
          window.location = logoutResult.logoutUrl as any;
        } else {
          await router.push({
            name: "login",
          });
        }
      } catch (e: any) {
        eventBus?.emit(
          "notify",
          `Error when trying to logout (${e.message})`,
          "error",
        );
      }
    };

    const isDemo = computed(() => isDemoMode());

    const switchDemoUser = async (targetUsername: string) => {
      const newUser = await mockService.loginBasic(targetUsername);
      eventBus?.emit("authenticated", newUser);
      eventBus?.emit("notify", `Switched to demo user: ${newUser.username} (${newUser.role})`, "info");
      if (newUser.role !== "admin" && router.currentRoute.value.path.startsWith("/configuration/users")) {
        router.push("/");
      }
    };

    const userName = computed(() => {
      if (props.user && props.user.username) {
        return props.user.username;
      }
      return "Settings";
    });

    const userRole = computed(() => {
      if (props.user && props.user.role) {
        return props.user.role;
      }
      return "";
    });

    const roleColor = computed(() => {
      if (userRole.value === "admin") return "error";
      if (userRole.value === "rw") return "primary";
      return "grey-darken-2";
    });

    const userSubtitle = computed(() => {
      if (props.user && props.user.username && props.user.username !== "anonymous") {
        return "Connected";
      }
      return "Preferences";
    });

    const userInitial = computed(() => {
      if (props.user && props.user.username) {
        return props.user.username.charAt(0).toUpperCase();
      }
      return "W";
    });

    onMounted(async () => {
      applyThemePreference(theme, themePreference.value);
      try {
        const appInfos = await getAppInfos();
        version.value = appInfos.version || "";
      } catch {
        // Ignore error if app info endpoint is unavailable
      }
    });

    return {
      mini,
      isAdmin,
      themePreference,
      containerIcon: getContainerIcon(),
      logIcon: getLogIcon(),
      configurationItemsSorted,
      setThemePreference,
      logout: performLogout,
      userName,
      userRole,
      roleColor,
      userSubtitle,
      userInitial,
      version,
      isDemo,
      switchDemoUser,
    };
  },
});
</script>

<style scoped>
.modern-drawer {
  transition: width 0.2s cubic-bezier(0.4, 0, 0.2, 1);
}

.drawer-header {
  height: 52px;
}

.brand-title {
  letter-spacing: 0.05em;
}

.section-label {
  font-size: 0.68rem !important;
  letter-spacing: 0.1em;
  font-weight: 700;
}

.nav-item {
  transition: background-color 0.15s ease, color 0.15s ease;
}

.user-item {
  cursor: pointer;
}

/* Segmented theme switch: grey track, raised selected button */
.theme-toggle {
  height: auto;
  padding: 3px;
  gap: 2px;
  border-radius: 10px;
  background: rgba(var(--v-theme-on-surface), 0.06);
}

.theme-toggle .v-btn {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  color: rgba(var(--v-theme-on-surface), 0.7);
}

.theme-toggle .v-btn.v-btn--active {
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
}

.theme-toggle.v-btn-toggle .v-btn.v-btn--active :deep(.v-btn__overlay) {
  opacity: 0;
}

.v-theme--dark .theme-toggle .v-btn.v-btn--active {
  background: rgba(var(--v-theme-on-surface), 0.14);
  box-shadow: none;
}
</style>

