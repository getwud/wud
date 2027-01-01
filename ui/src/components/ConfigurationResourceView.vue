<template>
  <v-container fluid class="pa-4">
    <v-card class="border" elevation="0" rounded="lg">
      <!-- Toolbar Header with Search & Actions -->
      <v-toolbar color="surface" density="compact" class="px-3 py-1">
        <v-icon :icon="headerIcon" class="mr-2 text-primary" size="24"></v-icon>
        <div class="d-flex align-center">
          <span class="text-title-medium font-weight-bold mr-2">{{ title }}</span>
          <v-chip size="x-small" color="primary" variant="tonal" class="font-weight-medium">
            {{ filteredItems.length }}
          </v-chip>
        </div>

        <v-spacer></v-spacer>

        <!-- Search Input -->
        <v-text-field
          v-model="search"
          prepend-inner-icon="mdi-magnify"
          :placeholder="`Search ${resourcePlural}...`"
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
          @click="$emit('refresh')"
          :loading="isLoading"
          title="Refresh"
        ></v-btn>
      </v-toolbar>

      <v-divider />

      <!-- Data Table -->
      <v-data-table
        v-model:items-per-page="itemsPerPage"
        :headers="headers"
        :items="filteredItems"
        item-value="id"
        hover
        class="bg-surface"
        @click:row="onRowClick"
      >
        <!-- Type / Provider Column -->
        <template #[`item.type`]="{ item }">
          <div class="d-flex align-center">
            <slot name="type-icon" :item="unwrapItem(item)">
              <v-icon v-if="typeIcon" size="small" class="mr-2 text-primary">
                {{ typeIcon }}
              </v-icon>
            </slot>
            <v-chip label color="primary" variant="tonal" size="small" class="font-weight-medium">
              {{ unwrapItem(item).type }}
            </v-chip>
          </div>
        </template>

        <!-- Name Column -->
        <template #[`item.name`]="{ item }">
          <span class="font-weight-medium">
            {{ unwrapItem(item).name }}
          </span>
        </template>

        <!-- Configuration Summary Column -->
        <template #[`item.configuration`]="{ item }">
          <v-chip label variant="outlined" class="text-medium-emphasis" size="small">
            {{ getConfigurationCount(unwrapItem(item)) }}
          </v-chip>
        </template>

        <!-- Empty state -->
        <template #no-data>
          <div class="pa-8 text-center text-medium-emphasis">
            <v-icon size="64" class="mb-4 opacity-50">{{ headerIcon }}</v-icon>
            <div class="text-title-large">No {{ resourcePlural }} found</div>
            <div class="text-body-medium" v-if="search">Try clearing your search</div>
            <div class="text-body-medium" v-else>No {{ resourcePlural }} configured</div>
          </div>
        </template>
      </v-data-table>
    </v-card>

    <!-- Slide-over Detail Drawer -->
    <v-navigation-drawer
      v-model="drawerOpen"
      location="right"
      temporary
      :width="560"
      class="border-s"
      elevation="5"
    >
      <template v-if="selectedItem">
        <!-- Drawer Header -->
        <v-toolbar flat color="surface" class="border-b px-2">
          <div class="d-flex align-center overflow-hidden mr-2" style="flex: 1">
            <slot name="drawer-icon" :item="selectedItem">
              <v-icon :icon="headerIcon" size="24" class="mr-2 text-primary flex-shrink-0" />
            </slot>
            <div class="text-truncate">
              <div class="text-title-medium font-weight-bold text-truncate">
                {{ selectedItem.name }}
              </div>
              <div class="text-body-small text-medium-emphasis text-truncate">
                {{ selectedItem.type }} {{ resourceSingular }} details
              </div>
            </div>
          </div>
          <slot name="drawer-header-actions" :item="selectedItem" />
          <v-btn
            icon="mdi-close"
            variant="text"
            size="small"
            @click="drawerOpen = false"
            title="Close details"
          ></v-btn>
        </v-toolbar>

        <!-- Drawer Body -->
        <div class="overflow-y-auto" style="max-height: calc(100vh - 64px);">
          <configuration-drawer-content :item="selectedItem" :fallback-icon="headerIcon">
            <template v-if="$slots['drawer-body-actions']" #actions>
              <slot name="drawer-body-actions" :item="selectedItem" />
            </template>
          </configuration-drawer-content>
        </div>
      </template>
    </v-navigation-drawer>

    <slot name="extra" :item="selectedItem" />
  </v-container>
</template>

<script lang="ts">
import ConfigurationDrawerContent from "@/components/ConfigurationDrawerContent.vue";
import { useItemsPerPage } from "@/composables/useItemsPerPage";
import type { ConfigurationResourceItem } from "@/utils/configuration";
import { defineComponent, type PropType } from "vue";

type DataTableItemWrapper = { raw?: ConfigurationResourceItem };
type DataTableRowArg =
  | { item?: ConfigurationResourceItem | DataTableItemWrapper }
  | ConfigurationResourceItem
  | null
  | undefined;

export default defineComponent({
  name: "ConfigurationResourceView",
  components: {
    ConfigurationDrawerContent,
  },

  props: {
    title: {
      type: String,
      required: true,
    },
    resourceSingular: {
      type: String,
      required: true,
    },
    resourcePlural: {
      type: String,
      required: true,
    },
    headerIcon: {
      type: String,
      required: true,
    },
    typeIcon: {
      type: String,
      default: "",
    },
    typeColumnTitle: {
      type: String,
      default: "Type",
    },
    items: {
      type: Array as PropType<ConfigurationResourceItem[]>,
      required: true,
    },
    isLoading: {
      type: Boolean,
      default: false,
    },
  },

  emits: {
    refresh: () => true,
    "update:selectedItem": (item: ConfigurationResourceItem | null) =>
      item === null || typeof item === "object",
  },

  setup() {
    const { itemsPerPage } = useItemsPerPage();
    return { itemsPerPage };
  },

  data() {
    return {
      search: "",
      drawerOpen: false,
      selectedItem: null as ConfigurationResourceItem | null,
    };
  },

  computed: {
    headers() {
      return [
        {
          title: this.typeColumnTitle,
          key: "type",
          value: (item: ConfigurationResourceItem) => item.type || "",
          sortable: true,
        },
        {
          title: "Name",
          key: "name",
          value: (item: ConfigurationResourceItem) => item.name || "",
          sortable: true,
        },
        {
          title: "Configuration",
          key: "configuration",
          value: (item: ConfigurationResourceItem) =>
            Object.keys(item.configuration || {}).length,
          sortable: true,
        },
      ];
    },
    filteredItems(): ConfigurationResourceItem[] {
      if (!this.search) {
        return this.items;
      }
      const query = this.search.toLowerCase().trim();
      return this.items.filter(
        (item) =>
          (item.name && item.name.toLowerCase().includes(query)) ||
          (item.type && item.type.toLowerCase().includes(query)) ||
          (item.id && item.id.toLowerCase().includes(query)),
      );
    },
  },

  watch: {
    items(newItems: ConfigurationResourceItem[]) {
      if (!this.selectedItem) {
        return;
      }
      const selectedKey = this.selectedItem.id || this.selectedItem.name;
      const updated = newItems.find(
        (item) => (item.id || item.name) === selectedKey,
      );
      if (updated) {
        this.selectedItem = updated;
        this.$emit("update:selectedItem", updated);
      }
    },
  },

  methods: {
    unwrapItem(
      entry: ConfigurationResourceItem | DataTableItemWrapper,
    ): ConfigurationResourceItem {
      if (entry && typeof entry === "object" && "raw" in entry && entry.raw) {
        return entry.raw;
      }
      return entry as ConfigurationResourceItem;
    },
    getConfigurationCount(item: ConfigurationResourceItem): string {
      const count = Object.keys(item.configuration || {}).length;
      return `${count} ${count === 1 ? "param" : "params"}`;
    },
    onRowClick(_event: unknown, row: DataTableRowArg) {
      if (!row) {
        return;
      }
      const candidate =
        "item" in row && row.item
          ? row.item
          : (row as ConfigurationResourceItem | DataTableItemWrapper);
      const item = this.unwrapItem(candidate);
      if (item) {
        this.selectedItem = item;
        this.drawerOpen = true;
        this.$emit("update:selectedItem", item);
      }
    },
  },
});
</script>

<style scoped>
:deep(.v-data-table tbody tr) {
  cursor: pointer;
  transition: background-color 0.25s cubic-bezier(0.16, 1, 0.3, 1), transform 0.25s ease;
}

:deep(.v-data-table tbody tr:hover) {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
  z-index: 1;
  position: relative;
}

:deep(.v-data-table tbody tr:hover .icon-renderer) {
  transform: scale(1.1);
  transition: transform 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
}
</style>
