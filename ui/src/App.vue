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
  onUpdated,
  inject,
  getCurrentInstance,
  watch,
  defineComponent,
} from "vue";
import { getUser } from "@/services/auth";
import NavigationDrawer from "@/components/NavigationDrawer.vue";
import LiveWatchHud from "@/components/LiveWatchHud.vue";
import SnackBar from "@/components/SnackBar.vue";
import { getServer } from "@/services/server";
import { eventService } from "@/services/event";
import { useRoute } from "vue-router";
import { useTheme } from "vuetify";
import {
  applyThemePreference,
  getStoredThemePreference,
  isThemePreference,
  storeThemePreference,
} from "@/services/theme";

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
    const eventBus = inject("eventBus") as any;
    const instance = getCurrentInstance();

    const snackbarMessage = ref("");
    const snackbarShow = ref(false);
    const snackbarLevel = ref("info");
    const user = ref(undefined);

    const items = computed(() => {
      return route.fullPath
        .replace("/", "")
        .split("/")
        .map((item) => ({
          text: item ? item : "Home",
          disabled: false,
          href: "",
        }));
    });

    const authenticated = computed(() => {
      return user.value !== undefined;
    });

    const onAuthenticated = (userData: any) => {
      user.value = userData;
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
      eventBus.on("authenticated", onAuthenticated);
      eventBus.on("notify", notify);
      eventBus.on("notify:close", notifyClose);
    });

    // Watch route changes to clear user on login page and check auth state
    watch(route, async (newRoute) => {
      if (newRoute.name === 'login') {
        user.value = undefined;
        eventService.disconnect();
      } else if (!user.value) {
        // Fallback auth check if user not set by router guard
        try {
          const currentUser = await getUser();
          if (currentUser && currentUser.username) {
            onAuthenticated(currentUser);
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

    onUpdated(async () => {
      if (
        authenticated.value &&
        instance &&
        !instance.appContext.config.globalProperties.$serverConfig
      ) {
        const server = await getServer();
        instance.appContext.config.globalProperties.$serverConfig =
          server.configuration;
      }
    });

    return {
      snackbarMessage,
      snackbarShow,
      snackbarLevel,
      user,
      items,
      authenticated,
    };
  },
});
</script>

<style scoped>
.main-background {
  /* background-color: #f5f5f5; */
}
</style>
