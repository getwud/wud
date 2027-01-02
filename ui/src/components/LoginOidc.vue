<template>
  <div class="py-4">
    <div class="text-center mb-6">
      <v-avatar color="primary" variant="tonal" size="56" class="mb-3 rounded-lg">
        <v-icon size="32" color="primary">mdi-shield-account-outline</v-icon>
      </v-avatar>
      <div class="text-title-medium font-weight-bold text-high-emphasis">
        Single Sign-On
      </div>
      <div class="text-body-medium text-medium-emphasis">
        Authenticate using your {{ displayName }} identity provider
      </div>
    </div>

    <v-btn
      block
      color="primary"
      size="large"
      rounded="lg"
      variant="flat"
      :loading="loading"
      class="font-weight-bold text-none"
      prepend-icon="mdi-openid"
      @click="redirect"
    >
      Sign in with {{ displayName }}
    </v-btn>
  </div>
</template>

<script lang="ts">
import { getOidcRedirection, redirectTo } from "@/services/auth";
import { getErrorMessage } from "@/utils/error";
import { defineComponent } from "vue";

export default defineComponent({
  props: {
    name: {
      type: String,
      required: true,
    },
  },
  data() {
    return {
      loading: false,
    };
  },
  computed: {
    displayName(): string {
      if (!this.name) return "OIDC";
      return this.name.charAt(0).toUpperCase() + this.name.slice(1);
    },
  },
  methods: {
    /**
     * Perform login.
     * @returns {Promise<void>}
     */
    async redirect() {
      try {
        this.loading = true;
        const next = (this.$route.query.next as string) || undefined;
        const redirection = await getOidcRedirection(this.name, next);
        if (redirection && redirection.url) {
          redirectTo(redirection.url);
        } else {
          throw new Error(
            redirection?.error || "Invalid redirection response from server",
          );
        }
      } catch (e: unknown) {
        this.loading = false;
        this.$eventBus?.emit(
          "notify",
          `Unable to connect to OIDC provider (${getErrorMessage(e)})`,
          "error",
        );
      }
    },
  },
});
</script>
