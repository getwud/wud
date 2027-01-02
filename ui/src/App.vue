<template>
  <v-app class="main-background">
    <snack-bar
      :message="snackbarMessage"
      :show="snackbarShow"
      :level="snackbarLevel"
    />

    <navigation-drawer v-if="authenticated" :user="user" />

    <!-- Sizes your content based upon application components -->
    <v-main>
      <v-row>
        <v-col>
          <router-view></router-view>
        </v-col>
      </v-row>
    </v-main>
    <live-watch-hud v-if="authenticated" />
  </v-app>
</template>

<script lang="ts">
import {
  ref,
  computed,
  onMounted,
  inject,
  getCurrentInstance,
  watch,
  defineComponent,
} from "vue";
import NavigationDrawer from "@/components/NavigationDrawer.vue";
import LiveWatchHud from "@/components/LiveWatchHud.vue";
import SnackBar from "@/components/SnackBar.vue";
import {
  ensureCurrentUser,
  setCurrentUser,
  useCurrentUser,
} from "@/composables/useCurrentUser";
import { ensureServerConfig } from "@/composables/useItemsPerPage";
import { eventService } from "@/services/event";
import { useRoute } from "vue-router";
import { useTheme } from "vuetify";
import {
  applyThemePreference,
  getStoredThemePreference,
  isThemePreference,
  storeThemePreference,
} from "@/services/theme";
import type { EventBus, User } from "@/types";

export default defineComponent({
  components: {
    NavigationDrawer,
    SnackBar,
    LiveWatchHud,
  },
  setup() {
    const route = useRoute();
    const theme = useTheme();
    applyThemePreference(theme, getStoredThemePreference());
    const eventBus = inject<EventBus>("eventBus");
    const instance = getCurrentInstance();

    const snackbarMessage = ref("");
    const snackbarShow = ref(false);
    const snackbarLevel = ref("info");
    const { currentUser } = useCurrentUser();

    const authenticated = computed(() => {
      return currentUser.value !== null;
    });

    const onAuthenticated = (userData?: User | null) => {
      setCurrentUser(userData ?? null);
      ensureServerConfig().then((config) => {
        if (config && instance) {
          instance.appContext.config.globalProperties.$serverConfig = config;
        }
      });
      const preference = userData?.preferences?.theme;
      if (isThemePreference(preference)) {
        applyThemePreference(theme, preference);
        storeThemePreference(preference);
      }
      eventService.connect();
    };

    const notify = (message: string, level = "info") => {
      snackbarMessage.value = message;
      snackbarShow.value = true;
      snackbarLevel.value = level;
    };

    const notifyClose = () => {
      snackbarMessage.value = "";
      snackbarShow.value = false;
    };

    onMounted(async () => {
      eventBus?.on("authenticated", (userData) =>
        onAuthenticated(userData as User | null | undefined),
      );
      eventBus?.on("notify", (message, level) =>
        notify(String(message), typeof level === "string" ? level : "info"),
      );
      eventBus?.on("notify:close", notifyClose);
    });

    // Watch route changes to clear user on login page and check auth state
    watch(route, async (newRoute) => {
      if (newRoute.name === 'login') {
        setCurrentUser(null);
        eventService.disconnect();
      } else if (!currentUser.value) {
        // Fallback auth check if user not set by router guard
        try {
          const fetchedUser = await ensureCurrentUser();
          if (fetchedUser && fetchedUser.username) {
            onAuthenticated(fetchedUser);
          } else {
            setCurrentUser(null);
          }
        } catch {
          // Ignore: user remains unauthenticated
        }
      }
    }, { immediate: true });

    // Disconnect event stream whenever the user is not authenticated
    watch(authenticated, (isAuthenticated) => {
      if (!isAuthenticated) {
        eventService.disconnect();
      }
    });

    return {
      snackbarMessage,
      snackbarShow,
      snackbarLevel,
      user: currentUser,
      authenticated,
    };
  },
});
</script>
