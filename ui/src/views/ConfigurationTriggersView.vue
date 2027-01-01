<template>
  <configuration-resource-view
    title="Triggers"
    resource-singular="trigger"
    resource-plural="triggers"
    :header-icon="triggerIcon"
    :items="triggers"
    :is-loading="isLoading"
    @refresh="refreshTriggers"
    @update:selected-item="selectedTrigger = $event"
  >
    <template #type-icon="{ item }">
      <IconRenderer
        :icon="item.icon || getTriggerProviderIcon(item.type || '', item)"
        :size="20"
        :margin-right="8"
      />
    </template>

    <template #drawer-icon="{ item }">
      <IconRenderer
        :icon="item.icon || getTriggerProviderIcon(item.type || '', item)"
        :size="24"
        class="mr-2 text-primary flex-shrink-0"
      />
    </template>

    <template v-if="canTestSelectedTrigger" #drawer-header-actions>
      <v-btn
        color="primary"
        variant="tonal"
        size="small"
        class="mr-2"
        prepend-icon="mdi-test-tube"
        @click="testDialogOpen = true"
      >
        Test
      </v-btn>
    </template>

    <template v-if="canTestSelectedTrigger" #drawer-body-actions>
      <v-btn
        variant="outlined"
        color="primary"
        size="small"
        block
        prepend-icon="mdi-test-tube"
        @click="testDialogOpen = true"
      >
        Test this trigger
      </v-btn>
    </template>

    <template #extra>
      <trigger-test-dialog
        v-if="canTestSelectedTrigger"
        v-model="testDialogOpen"
        :trigger="selectedTrigger"
      />
    </template>
  </configuration-resource-view>
</template>

<script lang="ts">
import ConfigurationResourceView from "@/components/ConfigurationResourceView.vue";
import IconRenderer from "@/components/IconRenderer.vue";
import TriggerTestDialog from "@/components/TriggerTestDialog.vue";
import { getUser } from "@/services/auth";
import { getAllTriggers, getTriggerIcon, getTriggerProviderIcon } from "@/services/trigger";
import type { UserItem } from "@/services/user";
import {
  loadConfigurationRoute,
  sortConfigurationItems,
  type ConfigurationResourceItem,
  type ConfigurationRouteVm,
  type TriggerResourceItem,
} from "@/utils/configuration";
import { defineComponent } from "vue";

interface TriggersRouteVm extends ConfigurationRouteVm {
  triggers: TriggerResourceItem[];
}

async function fetchSortedTriggers(): Promise<TriggerResourceItem[]> {
  const triggers: TriggerResourceItem[] = await getAllTriggers();
  return sortConfigurationItems(triggers);
}

export default defineComponent({
  name: "ConfigurationTriggersView",
  components: {
    ConfigurationResourceView,
    IconRenderer,
    TriggerTestDialog,
  },

  data() {
    return {
      triggers: [] as TriggerResourceItem[],
      selectedTrigger: null as TriggerResourceItem | null,
      testDialogOpen: false,
      isLoading: false,
      currentUser: null as Pick<UserItem, "role"> | null,
    };
  },

  async mounted() {
    try {
      this.currentUser = await getUser();
    } catch {
      // ignore
    }
  },

  computed: {
    canWrite(): boolean {
      if (!this.currentUser) return true;
      return this.currentUser.role === "admin" || this.currentUser.role === "rw";
    },
    canTestSelectedTrigger(): boolean {
      return this.canWrite && Boolean(this.selectedTrigger?.supportsSimulation);
    },
    triggerIcon(): string {
      return getTriggerIcon();
    },
  },

  methods: {
    getTriggerProviderIcon(provider: string, triggerItem?: ConfigurationResourceItem): string {
      return getTriggerProviderIcon(provider, triggerItem);
    },
    async refreshTriggers() {
      this.isLoading = true;
      try {
        this.triggers = await fetchSortedTriggers();
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        this.$eventBus?.emit(
          "notify",
          `Error when trying to load the triggers (${message})`,
          "error",
        );
      } finally {
        this.isLoading = false;
      }
    },
  },

  async beforeRouteEnter(_to, _from, next) {
    await loadConfigurationRoute<TriggerResourceItem, TriggersRouteVm>(
      fetchSortedTriggers,
      "triggers",
      next,
      (vm, items) => {
        vm.triggers = items;
      },
    );
  },
});
</script>
