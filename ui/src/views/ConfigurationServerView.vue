<template>
  <v-container fluid class="pa-4">
    <!-- Top Toolbar with Title, Search Filter & Refresh -->
    <v-card class="border mb-4" elevation="0" rounded="lg">
      <v-toolbar color="surface" density="compact" class="px-3 py-1">
        <v-icon :icon="serverIcon" class="mr-2 text-primary" size="24"></v-icon>
        <div class="d-flex align-center">
          <span class="text-title-medium font-weight-bold mr-2">Server &amp; System Configuration</span>
        </div>

        <v-spacer></v-spacer>

        <!-- Search Input -->
        <v-text-field
          v-model="search"
          prepend-inner-icon="mdi-magnify"
          placeholder="Filter parameters..."
          density="compact"
          variant="outlined"
          hide-details
          clearable
          single-line
          class="mr-2 search-field"
          style="max-width: 260px;"
        ></v-text-field>

        <v-btn
          icon="mdi-refresh"
          variant="text"
          size="small"
          @click="refreshServer"
          :loading="isLoading"
          title="Refresh"
        ></v-btn>
      </v-toolbar>
    </v-card>

    <!-- Dashboard Grid: Server, Logs, Store -->
    <v-row>
      <v-col
        v-for="card in cards"
        :key="card.id"
        cols="12"
        md="4"
        class="d-flex flex-column"
      >
        <v-card
          class="border fill-height d-flex flex-column dashboard-card"
          elevation="0"
          rounded="lg"
        >
          <!-- Card Header -->
          <v-toolbar color="surface" density="compact" class="px-3 py-1 border-b">
            <v-icon :icon="card.icon" class="mr-2 text-primary" size="22"></v-icon>
            <div class="d-flex flex-column justify-center overflow-hidden mr-2">
              <span class="text-title-small font-weight-bold text-truncate">{{ card.title }}</span>
            </div>
            <v-spacer></v-spacer>
            <v-chip
              size="x-small"
              color="primary"
              variant="tonal"
              class="font-weight-medium"
            >
              {{ card.filteredItems.length }} {{ card.filteredItems.length === 1 ? 'param' : 'params' }}
            </v-chip>
          </v-toolbar>

          <!-- Card Content / Parameters List -->
          <v-card-text class="pa-0 flex-grow-1 bg-surface">
            <ConfigurationParamsList
              :items="card.filteredItems"
              :empty-icon="card.icon"
              :empty-title="search ? 'No matching parameters' : 'Default configuration'"
              :empty-subtitle="search ? '' : 'No custom parameters set'"
              @copy="copyValue"
            />
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>
  </v-container>
</template>

<script lang="ts">
import ConfigurationParamsList from "@/components/ConfigurationParamsList.vue";
import { getServer, getServerIcon } from "@/services/server";
import { getLog, getLogIcon } from "@/services/log";
import { getStore, getStoreIcon } from "@/services/store";
import { copyAndNotify } from "@/services/clipboard";
import { flattenConfiguration, type ConfigurationParam } from "@/utils/configuration";
import { getErrorMessage } from "@/utils/error";
import type { EventBus, LogConfig, ServerInfo, StoreInfo } from "@/types";
import { defineComponent } from "vue";

interface ServerRouteVm {
  server: ServerInfo;
  store: StoreInfo;
  log: LogConfig | Record<string, unknown>;
  $eventBus?: EventBus;
}

export default defineComponent({
  name: "ConfigurationServerView",
  components: {
    ConfigurationParamsList,
  },
  data() {
    return {
      server: {} as ServerInfo,
      store: {} as StoreInfo,
      log: {} as LogConfig | Record<string, unknown>,
      search: "",
      isLoading: false,
    };
  },
  computed: {
    serverIcon(): string {
      return getServerIcon();
    },
    logIcon(): string {
      return getLogIcon();
    },
    storeIcon(): string {
      return getStoreIcon();
    },
    cards(): Array<{
      id: string;
      title: string;
      icon: string;
      items: ConfigurationParam[];
      filteredItems: ConfigurationParam[];
    }> {
      const sections = [
        {
          id: "server",
          title: "Server",
          icon: this.serverIcon,
          items: flattenConfiguration(this.server?.configuration),
        },
        {
          id: "logs",
          title: "Logs",
          icon: this.logIcon,
          items: flattenConfiguration(this.log),
        },
        {
          id: "store",
          title: "Store",
          icon: this.storeIcon,
          items: flattenConfiguration(this.store?.configuration),
        },
      ];

      return sections.map((section) => ({
        ...section,
        filteredItems: this.filterItems(section.items),
      }));
    },
  },

  methods: {
    filterItems(items: ConfigurationParam[]): ConfigurationParam[] {
      if (!this.search) {
        return items;
      }
      const s = this.search.toLowerCase().trim();
      return items.filter(
        (item) =>
          item.key.toLowerCase().includes(s) ||
          (typeof item.value === "string" && item.value.toLowerCase().includes(s)) ||
          (typeof item.value === "number" && String(item.value).includes(s)) ||
          (typeof item.value === "boolean" && String(item.value).includes(s))
      );
    },

    async copyValue(key: string, value: unknown) {
      await copyAndNotify(this.$eventBus, key, value);
    },

    async refreshServer() {
      this.isLoading = true;
      try {
        const [server, store, log] = await Promise.all([
          getServer(),
          getStore(),
          getLog(),
        ]);
        this.server = server;
        this.store = store;
        this.log = log;
      } catch (e: unknown) {
        this.$eventBus?.emit(
          "notify",
          `Error when trying to load the server configuration (${getErrorMessage(e)})`,
          "error"
        );
      } finally {
        this.isLoading = false;
      }
    },
  },

  async beforeRouteEnter(to, from, next) {
    try {
      const [server, store, log] = await Promise.all([
        getServer(),
        getStore(),
        getLog(),
      ]);

      next((vm) => {
        const serverVm = vm as unknown as ServerRouteVm;
        serverVm.server = server;
        serverVm.store = store;
        serverVm.log = log;
      });
    } catch (e: unknown) {
      next((vm) => {
        (vm as unknown as ServerRouteVm).$eventBus?.emit(
          "notify",
          `Error when trying to load the server configuration (${getErrorMessage(e)})`,
          "error"
        );
      });
    }
  },
});
</script>

<style scoped>
.dashboard-card {
  transition: transform 0.2s ease, box-shadow 0.2s ease;
}
.dashboard-card:hover {
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.06) !important;
}
</style>
