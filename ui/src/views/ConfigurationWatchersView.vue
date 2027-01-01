<template>
  <configuration-resource-view
    title="Watchers"
    resource-singular="watcher"
    resource-plural="watchers"
    :header-icon="watcherIcon"
    type-icon="mdi-radar"
    :items="watchers"
    :is-loading="isLoading"
    @refresh="refreshWatchers"
  />
</template>

<script lang="ts">
import ConfigurationResourceView from "@/components/ConfigurationResourceView.vue";
import { getAllWatchers, getWatcherIcon } from "@/services/watcher";
import {
  loadConfigurationRoute,
  sortConfigurationItems,
  type ConfigurationResourceItem,
  type ConfigurationRouteVm,
} from "@/utils/configuration";
import { defineComponent } from "vue";

interface WatchersRouteVm extends ConfigurationRouteVm {
  watchers: ConfigurationResourceItem[];
}

export default defineComponent({
  name: "ConfigurationWatchersView",
  components: {
    ConfigurationResourceView,
  },

  data() {
    return {
      watchers: [] as ConfigurationResourceItem[],
      isLoading: false,
    };
  },

  computed: {
    watcherIcon(): string {
      return getWatcherIcon();
    },
  },

  methods: {
    async refreshWatchers() {
      this.isLoading = true;
      try {
        const watchers = await getAllWatchers();
        this.watchers = sortConfigurationItems(watchers);
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        this.$eventBus?.emit(
          "notify",
          `Error when trying to load the watchers (${message})`,
          "error",
        );
      } finally {
        this.isLoading = false;
      }
    },
  },

  async beforeRouteEnter(_to, _from, next) {
    await loadConfigurationRoute<ConfigurationResourceItem, WatchersRouteVm>(
      getAllWatchers,
      "watchers",
      next,
      (vm, items) => {
        vm.watchers = items;
      },
    );
  },
});
</script>
