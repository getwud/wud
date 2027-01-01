<template>
  <configuration-resource-view
    title="Authentications"
    resource-singular="authentication"
    resource-plural="authentications"
    :header-icon="authenticationIcon"
    type-icon="mdi-key-outline"
    :items="authentications"
    :is-loading="isLoading"
    @refresh="refreshAuthentications"
  />
</template>

<script lang="ts">
import ConfigurationResourceView from "@/components/ConfigurationResourceView.vue";
import { getAllAuthentications, getAuthenticationIcon } from "@/services/authentication";
import {
  loadConfigurationRoute,
  sortConfigurationItems,
  type ConfigurationResourceItem,
  type ConfigurationRouteVm,
} from "@/utils/configuration";
import { defineComponent } from "vue";

interface AuthenticationsRouteVm extends ConfigurationRouteVm {
  authentications: ConfigurationResourceItem[];
}

export default defineComponent({
  name: "ConfigurationAuthenticationsView",
  components: {
    ConfigurationResourceView,
  },

  data() {
    return {
      authentications: [] as ConfigurationResourceItem[],
      isLoading: false,
    };
  },

  computed: {
    authenticationIcon(): string {
      return getAuthenticationIcon();
    },
  },

  methods: {
    async refreshAuthentications() {
      this.isLoading = true;
      try {
        const authentications = await getAllAuthentications();
        this.authentications = sortConfigurationItems(authentications);
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        this.$eventBus?.emit(
          "notify",
          `Error when trying to load the authentications (${message})`,
          "error",
        );
      } finally {
        this.isLoading = false;
      }
    },
  },

  async beforeRouteEnter(_to, _from, next) {
    await loadConfigurationRoute<ConfigurationResourceItem, AuthenticationsRouteVm>(
      getAllAuthentications,
      "authentications",
      next,
      (vm, items) => {
        vm.authentications = items;
      },
    );
  },
});
</script>
