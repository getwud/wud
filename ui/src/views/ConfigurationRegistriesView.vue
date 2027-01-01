<template>
  <configuration-resource-view
    title="Registries"
    resource-singular="registry"
    resource-plural="registries"
    type-column-title="Provider"
    :header-icon="registryIcon"
    :items="registries"
    :is-loading="isLoading"
    @refresh="refreshRegistries"
  >
    <template #type-icon="{ item }">
      <IconRenderer :icon="item.icon || 'si-docker'" :size="20" :margin-right="8" />
    </template>

    <template #drawer-icon="{ item }">
      <IconRenderer
        v-if="item.icon"
        :icon="item.icon"
        :size="24"
        class="mr-2 flex-shrink-0"
      />
    </template>
  </configuration-resource-view>
</template>

<script lang="ts">
import ConfigurationResourceView from "@/components/ConfigurationResourceView.vue";
import IconRenderer from "@/components/IconRenderer.vue";
import { getAllRegistries, getRegistryIcon, getRegistryProviderIcon } from "@/services/registry";
import {
  loadConfigurationRoute,
  sortConfigurationItems,
  type ConfigurationResourceItem,
  type ConfigurationRouteVm,
} from "@/utils/configuration";
import { defineComponent } from "vue";

interface RegistriesRouteVm extends ConfigurationRouteVm {
  registries: ConfigurationResourceItem[];
}

async function fetchEnrichedRegistries(): Promise<ConfigurationResourceItem[]> {
  const registries: ConfigurationResourceItem[] = await getAllRegistries();
  return sortConfigurationItems(
    registries.map((registry) => ({
      ...registry,
      icon:
        (typeof registry.configuration?.icon === "string" && registry.configuration.icon) ||
        getRegistryProviderIcon(registry.type || "", registry),
    })),
  );
}

export default defineComponent({
  name: "ConfigurationRegistriesView",
  components: {
    ConfigurationResourceView,
    IconRenderer,
  },

  data() {
    return {
      registries: [] as ConfigurationResourceItem[],
      isLoading: false,
    };
  },

  computed: {
    registryIcon(): string {
      return getRegistryIcon();
    },
  },

  methods: {
    async refreshRegistries() {
      this.isLoading = true;
      try {
        this.registries = await fetchEnrichedRegistries();
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        this.$eventBus?.emit(
          "notify",
          `Error when trying to load the registries (${message})`,
          "error",
        );
      } finally {
        this.isLoading = false;
      }
    },
  },

  async beforeRouteEnter(_to, _from, next) {
    await loadConfigurationRoute<ConfigurationResourceItem, RegistriesRouteVm>(
      fetchEnrichedRegistries,
      "registries",
      next,
      (vm, items) => {
        vm.registries = items;
      },
    );
  },
});
</script>
