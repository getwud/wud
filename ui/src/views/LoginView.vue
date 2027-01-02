<template>
  <v-container class="fill-height d-flex align-center justify-center pa-4">
    <v-card
      class="login-card w-100 rounded-lg border bg-surface pa-6 pa-sm-8"
      max-width="440"
      elevation="1"
    >
      <!-- Header -->
      <div class="d-flex flex-column align-center text-center mb-6">
        <v-avatar color="primary" variant="tonal" size="64" class="mb-3 rounded-lg">
          <v-img :src="logo" max-width="40" max-height="40" alt="WUD logo" />
        </v-avatar>
        <h1 class="text-headline-small font-weight-bold text-high-emphasis mb-1">
          What's Up Docker?
        </h1>
        <p class="text-body-medium text-medium-emphasis mb-0">
          Sign in to access your container dashboard
        </p>
      </div>

      <!-- Multiple Strategies Tabs -->
      <v-tabs
        v-if="strategies.length > 1"
        v-model="strategySelected"
        color="primary"
        grow
        density="comfortable"
        class="mb-4 border-b"
      >
        <v-tab
          v-for="strategy in strategies"
          :key="strategy.name"
          :prepend-icon="strategy.type === 'oidc' ? 'mdi-openid' : 'mdi-account-key-outline'"
          class="text-none font-weight-medium"
        >
          {{ formatStrategyName(strategy) }}
        </v-tab>
      </v-tabs>

      <!-- Strategy Content -->
      <v-window v-model="strategySelected">
        <v-window-item
          v-for="strategy in strategies"
          :key="strategy.type + strategy.name"
        >
          <login-basic
            v-if="strategy.type === 'basic'"
            @authentication-success="onAuthenticationSuccess"
          />
          <login-oidc
            v-if="strategy.type === 'oidc'"
            :name="strategy.name"
            @authentication-success="onAuthenticationSuccess"
          />
        </v-window-item>
      </v-window>
    </v-card>
  </v-container>
</template>

<script lang="ts">
import { inject, defineComponent } from "vue";
import type { NavigationGuardNext, RouteLocationNormalized } from "vue-router";
import { getOidcRedirection, getStrategies, redirectTo } from "@/services/auth";
import { isDemoMode } from "@/services/mock";
import { getErrorMessage } from "@/utils/error";
import type { AuthStrategy, EventBus } from "@/types";
import LoginBasic from "@/components/LoginBasic.vue";
import LoginOidc from "@/components/LoginOidc.vue";
import logo from "@/assets/wud-logo.svg";

interface LoginViewRouteVm {
  strategies: AuthStrategy[];
  eventBus?: EventBus;
}

/**
 * Is strategy supported for Web UI usage?
 * @param strategy
 * @returns {boolean}
 */
function isSupportedStrategy(strategy: { type?: string }): boolean {
  return strategy.type === "basic" || strategy.type === "oidc";
}

export default defineComponent({
  components: {
    LoginBasic,
    LoginOidc,
  },
  setup() {
    const eventBus = inject<EventBus>("eventBus");
    return {
      eventBus,
    };
  },
  data() {
    return {
      logo,
      strategies: [] as AuthStrategy[],
      strategySelected: 0,
    };
  },

  mounted() {
    const errorMsg = this.$route.query.error as string;
    if (errorMsg) {
      // Use window.history.replaceState() instead of $router.replace() to clean
      // the URL without triggering beforeRouteEnter again, which would cause an
      // infinite OIDC redirect loop when the user is denied access (fixes #1258).
      const url = new URL(window.location.href);
      url.searchParams.delete("error");
      window.history.replaceState({}, "", url.toString());
      setTimeout(() => {
        if (this.eventBus) {
          this.eventBus.emit("notify", errorMsg, "error");
        }
      }, 100);
    }
  },

  methods: {
    /**
     * Format display label for strategy tab.
     */
    formatStrategyName(strategy: AuthStrategy) {
      if (strategy.type === "basic") {
        return strategy.name === "Login" ? "Credentials" : strategy.name;
      }
      return strategy.name
        ? strategy.name.charAt(0).toUpperCase() + strategy.name.slice(1)
        : "OIDC";
    },

    isSupportedStrategy,

    /**
     * Handle authentication success.
     */
    onAuthenticationSuccess() {
      this.$router.push((this.$route.query.next as string) || "/");
    },
  },

  /**
   * Collect available auth strategies.
   * @param to
   * @param from
   * @param next
   * @returns {Promise<void>}
   */
  async beforeRouteEnter(
    to: RouteLocationNormalized,
    _from: RouteLocationNormalized,
    next: NavigationGuardNext,
  ) {
    // In demo mode we normally redirect away from the login page, but allow
    // access when capturing screenshots by passing `screenshots=true` in the
    // query (e.g. #/login?screenshots=true).
    if (isDemoMode() && !to.query?.screenshots) {
      return next("/");
    }
    try {
      const strategies = await getStrategies();

      // If anonymous auth is enabled then no need to login => go home
      if (strategies.find((strategy) => strategy.type === "anonymous")) {
        return next("/");
      }

      // Filter supported strategies for UI
      const supported = strategies.filter(isSupportedStrategy);

      // Auto-redirect if:
      // 1. An OIDC strategy has redirect: true configured, OR
      // 2. ONLY OIDC is enabled (no basic auth)
      // AND no error is present in query parameters
      const hasError = Boolean(to?.query?.error);
      const oidcWithExplicitRedirect =
        !hasError &&
        supported.find(
          (strategy) => strategy.type === "oidc" && strategy.redirect,
        );
      const isOnlyOidc =
        !hasError && supported.length === 1 && supported[0].type === "oidc";
      const oidcToRedirect =
        oidcWithExplicitRedirect || (isOnlyOidc ? supported[0] : null);

      if (oidcToRedirect) {
        const nextUrl = (to?.query?.next as string) || undefined;
        const redirection = await getOidcRedirection(
          oidcToRedirect.name,
          nextUrl,
        );
        if (redirection && redirection.url) {
          redirectTo(redirection.url);
          return;
        }
        throw new Error(
          redirection?.error || "Invalid redirection response from server",
        );
      }

      next(async (vm) => {
        (vm as unknown as LoginViewRouteVm).strategies = supported;
      });
    } catch (e: unknown) {
      next((vm) => {
        const loginVm = vm as unknown as LoginViewRouteVm;
        if (loginVm.eventBus) {
          loginVm.eventBus.emit(
            "notify",
            `Error when trying to get the authentication strategies (${getErrorMessage(e)})`,
            "error",
          );
        }
      });
    }
  },
});
</script>

<style scoped>
.login-card {
  box-shadow: 0 4px 20px -2px rgba(0, 0, 0, 0.05);
}
</style>
