<template>
  <div class="filter-toolbar bg-surface" :class="compact ? 'compact-toolbar pa-2' : 'pa-4'">
    <!-- Top toolbar: Title, Stats, Toggles, Actions -->
    <div class="d-flex flex-wrap align-center justify-space-between gap-3 toolbar-top" :class="{ 'mb-3': showFilters }">
      <!-- Left side: Icon, Title & Counts -->
      <div class="d-flex align-center gap-2 toolbar-heading">
        <v-icon color="primary" size="24" class="mr-2">mdi-docker</v-icon>
        <span class="text-title-medium font-weight-bold mr-2 toolbar-title">Containers</span>
        <v-chip
          v-if="totalCount !== undefined"
          size="small"
          variant="tonal"
          color="primary"
          class="font-weight-medium"
        >
          <template v-if="filteredCount !== undefined && filteredCount !== totalCount">
            {{ filteredCount }} / {{ totalCount }}
          </template>
          <template v-else>
            {{ totalCount }}
          </template>
        </v-chip>
        <v-btn
          v-if="compact && updateCount !== undefined"
          type="button"
          size="small"
          rounded="pill"
          :color="updateCount === 0 && !updateAvailable ? undefined : 'warning'"
          :variant="updateAvailable ? 'flat' : 'tonal'"
          :aria-pressed="updateAvailable"
          class="updates-badge font-weight-medium"
          @click="emitUpdateAvailableChanged"
        >
          {{ updateCount }} {{ updateCount === 1 ? 'update' : 'updates' }}
        </v-btn>
      </div>

      <!-- Right side: Switches, Reset & Refresh Button -->
      <div class="d-flex align-center flex-wrap gap-3 toolbar-actions">
        <v-btn
          v-if="compact"
          variant="tonal"
          size="small"
          prepend-icon="mdi-filter-variant"
          :aria-expanded="showFilters"
          :aria-controls="`${filtersId}-toggles ${filtersId}-fields`"
          @click="filtersExpanded = !filtersExpanded"
        >
          Filters<span v-if="hasActiveFilters" class="d-sr-only"> (active)</span>
          <v-icon v-if="hasActiveFilters" end size="x-small" aria-hidden="true">mdi-circle</v-icon>
        </v-btn>

        <div v-show="showFilters" :id="`${filtersId}-toggles`" :class="compact ? 'compact-toggles' : 'desktop-filter-toggles'">
          <div class="d-flex align-center flex-wrap" :class="{ 'desktop-filter-toggles': !compact }">
            <v-switch
              class="switch-compact mr-2"
              label="Update available"
              v-model="updateAvailableLocal"
              @update:modelValue="emitUpdateAvailableChanged"
              :hide-details="true"
              density="compact"
              color="warning"
            />

            <v-switch
              class="switch-compact mr-2"
              label="Oldest first"
              v-model="oldestFirstLocal"
              @update:modelValue="emitOldestFirstChanged"
              :hide-details="true"
              density="compact"
              color="primary"
            />

            <v-btn
              v-if="hasActiveFilters"
              variant="text"
              size="small"
              density="comfortable"
              prepend-icon="mdi-filter-off-outline"
              class="mr-2 text-medium-emphasis"
              @click="resetFilters"
            >
              Reset
            </v-btn>

          </div>
        </div>

        <v-btn
          v-if="canWrite"
          color="primary"
          variant="flat"
          size="small"
          @click.stop="refreshAllContainers"
          :loading="isRefreshing"
          prepend-icon="mdi-refresh"
          class="font-weight-medium"
          :class="{ 'compact-watch': compact }"
        >
          Watch now
        </v-btn>
      </div>
    </div>

    <!-- Bottom Filters Row: Selects & Autocomplete -->
    <v-row v-show="showFilters" :id="`${filtersId}-fields`" density="compact">
      <v-col cols="12" sm="6" md="4" lg="2">
        <v-text-field
          :hide-details="true"
          v-model="searchQuery"
          @update:modelValue="emitSearchChanged"
          :clearable="true"
          label="Search"
          placeholder="Filter containers..."
          variant="outlined"
          density="compact"
          prepend-inner-icon="mdi-magnify"
        ></v-text-field>
      </v-col>
      <v-col cols="12" sm="6" md="4" lg="2">
        <v-select
          :hide-details="true"
          v-model="stackSelected"
          :items="stacks"
          @update:modelValue="emitStackChanged"
          :clearable="true"
          label="Stack"
          variant="outlined"
          density="compact"
          prepend-inner-icon="mdi-layers-outline"
        ></v-select>
      </v-col>
      <v-col cols="12" sm="6" md="4" lg="2">
        <v-select
          :hide-details="true"
          v-model="watcherSelected"
          :items="watchers"
          @update:modelValue="emitWatcherChanged"
          :clearable="true"
          label="Watcher"
          variant="outlined"
          density="compact"
          prepend-inner-icon="mdi-eye-outline"
        ></v-select>
      </v-col>
      <v-col cols="12" sm="6" md="4" lg="2">
        <v-select
          :hide-details="true"
          v-model="registrySelected"
          :items="registries"
          @update:modelValue="emitRegistryChanged"
          :clearable="true"
          label="Registry"
          variant="outlined"
          density="compact"
          prepend-inner-icon="mdi-database-outline"
        ></v-select>
      </v-col>
      <v-col cols="12" sm="6" md="4" lg="2">
        <v-select
          :hide-details="true"
          v-model="updateKindSelected"
          :items="updateKinds"
          @update:modelValue="emitUpdateKindChanged"
          :clearable="true"
          multiple
          chips
          closable-chips
          label="Update kind"
          variant="outlined"
          density="compact"
          prepend-inner-icon="mdi-tag-outline"
        ></v-select>
      </v-col>
      <v-col cols="12" sm="6" md="4" lg="2">
        <v-autocomplete
          label="Group by label"
          :items="groupLabels"
          v-model="groupByLabelLocal"
          @update:modelValue="emitGroupByLabelChanged"
          clearable
          variant="outlined"
          density="compact"
          :hide-details="true"
          prepend-inner-icon="mdi-label-multiple-outline"
        ></v-autocomplete>
      </v-col>
    </v-row>
  </div>
</template>

<script lang="ts">
import { refreshAllContainers } from "@/services/container";
import { getErrorMessage } from "@/utils/error";
import { defineComponent, useId, type PropType } from "vue";

export default defineComponent({
  setup() {
    return { filtersId: useId() };
  },

  props: {
    compact: Boolean,
    totalCount: {
      type: Number,
      required: false,
    },
    filteredCount: {
      type: Number,
      required: false,
    },
    updateCount: Number,
    registries: {
      type: Array,
      required: true,
    },
    registrySelectedInit: {
      type: String,
      required: true,
    },
    watchers: {
      type: Array,
      required: true,
    },
    watcherSelectedInit: {
      type: String,
      required: true,
    },
    stacks: {
      type: Array,
      required: false,
      default: () => [],
    },
    stackSelectedInit: {
      type: String,
      required: false,
      default: "",
    },
    searchQueryInit: {
      type: String,
      required: false,
      default: "",
    },
    updateKinds: {
      type: Array,
      required: true,
    },
    updateKindSelectedInit: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    updateAvailable: {
      type: Boolean,
      required: true,
    },
    oldestFirst: {
      type: Boolean,
      required: true,
    },
    groupLabels: {
      type: Array,
      required: true,
    },
    groupByLabel: {
      type: String,
      required: false,
    },
    canWrite: {
      type: Boolean,
      default: true,
    },
  },

  data() {
    return {
      filtersExpanded: false,
      isRefreshing: false,
      registrySelected: "",
      watcherSelected: "",
      stackSelected: this.stackSelectedInit || "",
      searchQuery: this.searchQueryInit || "",
      updateKindSelected: [] as string[],
      updateAvailableLocal: this.updateAvailable,
      oldestFirstLocal: this.oldestFirst,
      groupByLabelLocal: this.groupByLabel,
    };
  },

  computed: {
    showFilters(): boolean {
      return !this.compact || this.filtersExpanded;
    },
    hasActiveFilters(): boolean {
      return Boolean(
        this.registrySelected ||
        this.watcherSelected ||
        this.stackSelected ||
        this.searchQuery ||
        this.updateKindSelected?.length ||
        this.groupByLabelLocal ||
        this.updateAvailableLocal ||
        this.oldestFirstLocal
      );
    },
  },

  methods: {
    emitRegistryChanged() {
      this.$emit("registry-changed", this.registrySelected ?? "");
    },
    emitWatcherChanged() {
      this.$emit("watcher-changed", this.watcherSelected ?? "");
    },
    emitStackChanged() {
      this.$emit("stack-changed", this.stackSelected ?? "");
    },
    emitSearchChanged() {
      this.$emit("search-changed", this.searchQuery ?? "");
    },
    emitUpdateKindChanged() {
      this.$emit("update-kind-changed", this.updateKindSelected ?? []);
    },
    emitUpdateAvailableChanged() {
      this.$emit("update-available-changed");
    },
    emitOldestFirstChanged() {
      this.$emit("oldest-first-changed");
    },
    emitGroupByLabelChanged(newLabel: string) {
      this.$emit("group-by-label-changed", newLabel ?? "");
    },
    resetFilters() {
      this.registrySelected = "";
      this.watcherSelected = "";
      this.stackSelected = "";
      this.searchQuery = "";
      this.updateKindSelected = [];
      this.groupByLabelLocal = "";
      this.updateAvailableLocal = false;
      this.oldestFirstLocal = false;
      this.emitRegistryChanged();
      this.emitWatcherChanged();
      this.emitStackChanged();
      this.emitSearchChanged();
      this.emitUpdateKindChanged();
      this.emitGroupByLabelChanged("");
      this.$emit("reset-filters");
    },
    async refreshAllContainers() {
      this.isRefreshing = true;
      try {
        await refreshAllContainers();
        this.$eventBus.emit("notify", "Watch started. Live updates enabled.");
        // we no longer emit refresh-all-containers because updates come via SSE
      } catch (e: unknown) {
        this.$eventBus.emit(
          "notify",
          `Error when trying to refresh all containers (${getErrorMessage(e)})`,
          "error",
        );
      } finally {
        setTimeout(() => {
          this.isRefreshing = false;
        }, 500);
      }
    },
  },

  async beforeUpdate() {
    this.registrySelected = this.registrySelectedInit;
    this.watcherSelected = this.watcherSelectedInit;
    this.stackSelected = this.stackSelectedInit || "";
    this.searchQuery = this.searchQueryInit || "";
    this.updateKindSelected = [...(this.updateKindSelectedInit || [])];
    this.updateAvailableLocal = this.updateAvailable;
    this.oldestFirstLocal = this.oldestFirst;
    this.groupByLabelLocal = this.groupByLabel;
  },
});
</script>

<style scoped>
.compact-toolbar .toolbar-top {
  align-items: stretch !important;
  flex-direction: column;
  gap: 8px;
}

.compact-toolbar .toolbar-heading {
  flex-wrap: wrap;
  gap: 6px;
}

.compact-toolbar .toolbar-heading > .mr-2 {
  margin-inline-end: 0 !important;
}

.compact-toolbar .toolbar-title {
  white-space: nowrap;
}

.updates-badge {
  min-width: 0;
  height: 24px;
  padding-inline: 8px;
  letter-spacing: normal;
  text-transform: none;
}

.updates-badge:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}

.compact-toolbar .toolbar-actions {
  gap: 6px;
}

.compact-toolbar .toolbar-actions > .v-btn {
  padding-inline: 8px;
  letter-spacing: normal;
}

.compact-watch {
  margin-inline-start: auto;
}

.compact-toggles {
  order: 1;
  flex-basis: 100%;
}
.desktop-filter-toggles {
  display: contents !important;
}
.gap-2 {
  gap: 8px;
}
.gap-3 {
  gap: 12px;
}
.switch-compact {
  display: inline-flex;
  align-items: center;
}
:deep(.v-switch .v-selection-control) {
  min-height: auto;
}
:deep(.v-switch .v-label) {
  font-size: 0.8125rem;
}
</style>
