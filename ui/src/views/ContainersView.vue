<template>
  <v-container fluid :class="compact ? 'pa-2' : 'pa-4'">
    <v-card class="border" elevation="0" rounded="lg">
      <container-filter
        :registries="registries"
        :registry-selected-init="registrySelected"
        :watchers="watchers"
        :watcher-selected-init="watcherSelected"
        :stacks="stacks"
        :stack-selected-init="stackSelected"
        :search-query-init="searchQuery"
        :update-kinds="updateKinds"
        :update-kind-selected-init="updateKindSelected"
        :updateAvailable="updateAvailableSelected"
        :oldestFirst="oldestFirst"
        :groupByLabel="groupByLabel"
        :groupLabels="allContainerLabels"
        :total-count="containers.length"
        :filtered-count="containersFiltered.length"
        :update-count="updateCount"
        :can-write="canWrite"
        :compact="compact"
        @registry-changed="onRegistryChanged"
        @watcher-changed="onWatcherChanged"
        @stack-changed="onStackChanged"
        @search-changed="onSearchChanged"
        @update-available-changed="onUpdateAvailableChanged"
        @oldest-first-changed="onOldestFirstChanged"
        @group-by-label-changed="onGroupByLabelChanged"
        @update-kind-changed="onUpdateKindChanged"
        
        @reset-filters="onResetFilters"
      />
      
      <v-divider />

      <v-sheet
        v-if="canWrite && selectedContainers.length > 0"
        class="d-flex align-center flex-wrap px-4 py-2 selection-bar"
        data-testid="selection-bar"
      >
        <v-chip label color="primary" variant="flat" size="small" class="font-weight-bold mr-3">
          <v-icon start size="small">mdi-checkbox-marked-outline</v-icon>
          {{ selectedContainers.length }} selected
        </v-chip>
        <v-btn
          color="primary"
          variant="flat"
          size="small"
          prepend-icon="mdi-package-down"
          class="mr-2"
          data-testid="update-selected"
          @click="openBatchUpdateDialog"
        >
          Update selected
        </v-btn>
        <v-btn
          v-if="stackCompletionCandidates.length > 0"
          color="secondary"
          variant="tonal"
          size="small"
          prepend-icon="mdi-layers-plus"
          class="mr-2"
          data-testid="add-stacks"
          :title="'Also select the other ' + stackCompletionCandidates.length + ' updatable container(s) of the same stack(s)'"
          @click="addStacksToSelection"
        >
          Add rest of {{ selectedStacks.length === 1 ? 'stack' : 'stacks' }}
          <span class="ml-1 text-body-small">(+{{ stackCompletionCandidates.length }})</span>
        </v-btn>
        <v-spacer />
        <v-btn
          variant="text"
          size="small"
          prepend-icon="mdi-close"
          data-testid="clear-selection"
          @click="clearSelection"
        >
          Clear
        </v-btn>
      </v-sheet>

      <v-data-table
        :key="groupByLabel || 'flat'"
        v-model:items-per-page="itemsPerPage"
        v-model="selectedIds"
        :show-select="canWrite"
        :item-selectable="isSelectable"
        :headers="headers"
        :row-props="compact ? { role: 'row' } : undefined"
        :items="containersFiltered"
        item-value="id"
        :group-by="groupBy"
        page-by="auto"
        hover
        :mobile="false"
        class="bg-surface"
        :class="{ 'compact-containers': compact, 'compact-selectable': compact && canWrite }"
        @click:row="onRowClick"
      >
        <template #group-header="{ item, columns, toggleGroup, isGroupOpen }">
          <tr class="v-data-table-group-header-row" @click="toggleGroup(item)">
            <td :colspan="columns.length" class="py-2.5 px-4 group-header-cell">
              <div class="d-flex align-center">
                <v-btn
                  :icon="isGroupOpen(item) ? 'mdi-chevron-down' : 'mdi-chevron-right'"
                  size="x-small"
                  variant="tonal"
                  color="primary"
                  density="comfortable"
                  class="mr-3 group-chevron"
                  @click.stop="toggleGroup(item)"
                />
                
                <v-icon size="small" color="primary" class="mr-1.5 opacity-80">mdi-tag-outline</v-icon>
                
                <span class="group-label-name text-body-small font-weight-bold text-uppercase">
                  {{ groupByLabel }}
                </span>
                
                <span class="mx-2 text-disabled font-weight-light">/</span>
                
                <span 
                  class="group-label-value font-weight-bold text-body-medium"
                  :class="item.value === '(empty)' ? 'text-disabled font-italic' : ''"
                >
                  {{ item.value }}
                </span>
                
                <v-chip
                  size="x-small"
                  variant="tonal"
                  color="primary"
                  class="ml-3 font-weight-medium"
                >
                  <v-icon start size="x-small">mdi-docker</v-icon>
                  {{ item.items.length }} {{ item.items.length > 1 ? 'containers' : 'container' }}
                </v-chip>
              </div>
            </td>
          </tr>
        </template>

        <template #[`item.watcher`]="{ item }">
              <v-chip label color="primary" variant="tonal" size="small">
                <v-icon start size="small">mdi-update</v-icon>
                {{ item.watcher }}
              </v-chip>
            </template>
            
            <template #[`item.registry`]="{ item }">
              <div class="d-flex align-center">
                <IconRenderer 
                  :icon="getRegistryProviderIcon(item.image?.registry?.name)"
                  :size="20"
                  :margin-right="8"
                />
                {{ item.image?.registry?.name }}
              </div>
            </template>

            <template #[`item.stack`]="{ item }">
              <v-chip
                v-if="item.stack"
                label
                color="secondary"
                variant="tonal"
                size="small"
                class="font-weight-medium cursor-pointer"
                @click.stop="onStackChipClick(item.stack)"
                title="Filter by this stack"
              >
                <v-icon start size="small">mdi-layers-outline</v-icon>
                {{ item.stack }}
              </v-chip>
              <span v-else class="text-disabled text-body-small">-</span>
            </template>

            <template #[`item.displayName`]="{ item }">
              <container-compact-summary
                v-if="compact"
                :name="item.displayName || item.name"
                :icon="item.displayIcon"
                :installed="getCurrentVersion(item)"
                :available="item.updateAvailable ? getFormattedNewVersion(item) : undefined"
                :update-color="getNewVersionClass(item)"
                :status="getCompactStatus(item)"
                :check-failed="Boolean(item.error)"
                :watcher="item.watcher"
                :registry="item.image?.registry?.name"
                :stack="item.stack"
                :upstream="item.image?.upstream"
                :release-notes="getSafeExternalUrl((item.updateAvailable && item.result?.changelogUrl) || item.changelogUrl)"
                @open="openContainerDrawer(item)"
              />
              <div v-else class="d-flex align-center font-weight-medium">
                <IconRenderer 
                  :icon="item.displayIcon || 'mdi:docker'"
                  :size="20"
                  :margin-right="8"
                />
                <span>{{ item.displayName }}</span>
                <v-tooltip bottom v-if="item.isOfficial">
                  <template v-slot:activator="{ props }">
                    <v-icon
                      size="small"
                      color="primary"
                      class="ml-1"
                      v-bind="props"
                    >
                      mdi-check-decagram
                    </v-icon>
                  </template>
                  <span>Official Docker Image</span>
                </v-tooltip>
                <v-tooltip bottom v-if="item.image?.upstream">
                  <template v-slot:activator="{ props }">
                    <v-icon
                      size="small"
                      color="info"
                      class="ml-1"
                      v-bind="props"
                    >
                      mdi-source-branch
                    </v-icon>
                  </template>
                  <span>
                    Locally built image tracking upstream
                    {{ item.image.upstream.name }}:{{ item.image.upstream.tag }}.
                    Updates require a rebuild.
                  </span>
                </v-tooltip>
              </div>
            </template>

            <template #[`item.currentVersion`]="{ item }">
              <div class="d-flex flex-column align-start py-1">
                <v-chip label variant="tonal" size="small" class="font-weight-medium">
                  {{ getCurrentVersion(item).primary }}
                </v-chip>
                <v-tooltip v-if="getCurrentVersion(item).secondary" bottom>
                  <template v-slot:activator="{ props }">
                    <span
                      v-bind="props"
                      class="text-body-small text-medium-emphasis text-truncate version-subtext mt-0.5"
                      data-testid="current-version-subtext"
                    >
                      {{ getCurrentVersion(item).secondary }}
                    </span>
                  </template>
                  <span class="text-body-small">Version: {{ getCurrentVersion(item).secondary }}</span>
                </v-tooltip>
              </div>
            </template>

            <template #[`item.update`]="{ item }">
              <template v-if="item.updateAvailable">
                <div class="d-flex flex-column align-start py-1">
                  <div class="d-inline-flex align-center">
                    <v-tooltip bottom>
                      <template v-slot:activator="{ props }">
                        <v-chip
                          label
                          variant="flat"
                          :color="getNewVersionClass(item)"
                          size="small"
                          v-bind="props"
                          @click.stop="copyToClipboard('container new version', getFormattedNewVersion(item).copyValue)"
                          class="cursor-pointer font-weight-bold"
                        >
                          <v-icon start size="small">mdi-arrow-up-bold</v-icon>
                          {{ getFormattedNewVersion(item).primary }}
                        </v-chip>
                      </template>
                      <span class="text-body-small">{{ getNewVersionTooltip(item) }}</span>
                    </v-tooltip>
                    <v-tooltip
                      bottom
                      v-for="candidate in getOtherUpdateCandidates(item)"
                      :key="candidate.kind"
                    >
                      <template v-slot:activator="{ props }">
                        <v-chip
                          label
                          variant="tonal"
                          :color="getSemverDiffColor(candidate.kind)"
                          size="small"
                          v-bind="props"
                          @click.stop="copyToClipboard(`container ${candidate.kind} version`, candidate.tag)"
                          class="cursor-pointer font-weight-bold ml-1"
                        >
                          {{ candidate.tag }}
                        </v-chip>
                      </template>
                      <span class="text-body-small">{{ candidate.kind }} update &ndash; copy to clipboard</span>
                    </v-tooltip>
                    <v-tooltip bottom v-if="getSafeExternalUrl(item.result?.changelogUrl || item.changelogUrl)">
                      <template v-slot:activator="{ props }">
                        <v-btn
                          icon="mdi-history"
                          variant="text"
                          color="secondary"
                          size="small"
                          class="ml-1"
                          :href="getSafeExternalUrl(item.result?.changelogUrl || item.changelogUrl)"
                          target="_blank"
                          rel="noopener noreferrer"
                          v-bind="props"
                          @click.stop
                          :aria-label="`View release notes for ${getNewVersion(item)}`"
                        />
                      </template>
                      <span>View release notes for {{ getNewVersion(item) }}</span>
                    </v-tooltip>
                  </div>
                  <v-tooltip v-if="getFormattedNewVersion(item).secondary" bottom>
                    <template v-slot:activator="{ props }">
                      <span
                        v-bind="props"
                        class="text-body-small text-medium-emphasis text-truncate version-subtext mt-0.5"
                        data-testid="update-version-subtext"
                      >
                        {{ getFormattedNewVersion(item).secondary }}
                      </span>
                    </template>
                    <span class="text-body-small">{{ getFormattedNewVersion(item).fullDigest || getFormattedNewVersion(item).secondary }}</span>
                  </v-tooltip>
                </div>
              </template>
              <template v-else-if="item.isSnoozed || item.snoozedVersion">
                <v-tooltip bottom>
                  <template v-slot:activator="{ props }">
                    <v-chip
                      label
                      variant="tonal"
                      color="warning"
                      size="small"
                      v-bind="props"
                      class="font-weight-medium"
                    >
                      <v-icon start size="small">mdi-bell-sleep</v-icon>
                      Snoozed ({{ getSnoozedVersion(item).label }})
                    </v-chip>
                  </template>
                  <span>
                    Update snoozed{{ getSnoozedVersion(item).isShortened ? ` (${getSnoozedVersion(item).fullValue})` : '' }}{{ item.snoozedUntil ? ` until ${new Date(item.snoozedUntil).toLocaleString()}` : ' indefinitely' }}
                  </span>
                </v-tooltip>
              </template>
              <template v-else-if="item.isCoolingDown">
                <v-tooltip bottom>
                  <template v-slot:activator="{ props }">
                    <v-chip
                      label
                      variant="tonal"
                      color="info"
                      size="small"
                      v-bind="props"
                      class="font-weight-medium"
                    >
                      <v-icon start size="small">mdi-timer-sand</v-icon>
                      Cooling down
                    </v-chip>
                  </template>
                  <span>
                    Update available but cooling down{{ item.coolingDownUntil ? ` until ${new Date(item.coolingDownUntil).toLocaleString()}` : '' }}
                  </span>
                </v-tooltip>
              </template>
              <span v-else-if="!item.error" class="text-medium-emphasis text-body-small">Up to date</span>
              <v-tooltip bottom v-if="item.error">
                <template v-slot:activator="{ props }">
                  <v-chip
                    label
                    variant="tonal"
                    color="error"
                    size="small"
                    v-bind="props"
                    class="font-weight-medium my-1"
                    data-testid="check-failed-chip"
                  >
                    <v-icon start size="small">mdi-alert</v-icon>
                    Check failed
                  </v-chip>
                </template>
                <span>{{ item.error.message }}</span>
              </v-tooltip>
            </template>

            <template #[`item.actions`]="{ item }">
              <div :class="compact ? 'compact-action-group' : 'd-inline-flex align-center justify-end flex-nowrap'">
                <v-tooltip
                  v-if="!compact && getSafeExternalUrl(item.upstreamUrl)"
                  location="bottom"
                >
                  <template v-slot:activator="{ props }">
                    <v-btn
                      icon="mdi-code-tags"
                      variant="text"
                      size="small"
                      class="source-link-btn"
                      :href="getSafeExternalUrl(item.upstreamUrl)"
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="source-link-btn"
                      :aria-label="`View source code for ${item.displayName || item.name}`"
                      v-bind="props"
                      @click.stop
                    />
                  </template>
                  <span>{{ getUpstreamTooltip(item.upstreamUrl) }}</span>
                </v-tooltip>
                <v-menu location="bottom end">
                  <template v-slot:activator="{ props }">
                    <v-btn
                      icon="mdi-dots-vertical"
                      variant="text"
                      size="small"
                      v-bind="props"
                      @click.stop
                      :aria-label="compact ? `Actions for ${item.displayName || item.name}` : 'Actions'"
                    />
                  </template>
                  <v-list density="compact">
                    <v-list-item
                      v-if="(item.updateAvailable || item.isCoolingDown) && canWrite"
                      :prepend-icon="item.image?.upstream ? 'mdi-source-branch' : 'mdi-package-down'"
                      :title="item.image?.upstream ? (item.isCoolingDown ? 'Override cooldown & rebuild' : 'Rebuild container') : (item.isCoolingDown ? 'Override cooldown & update' : 'Update container')"
                      class="text-primary"
                      @click.stop="openUpdateDialog(item)"
                    />
                    <v-list-item
                      v-if="item.updateAvailable && canWrite"
                      prepend-icon="mdi-bell-sleep"
                      title="Snooze update"
                      @click.stop="openSnoozeDialog(item)"
                    />
                    <v-list-item
                      v-if="(item.isSnoozed || item.snoozedVersion) && canWrite"
                      prepend-icon="mdi-bell-ring"
                      title="Unsnooze update"
                      @click.stop="executeUnsnooze(item)"
                    />
                    <v-list-item
                      v-if="getSafeExternalUrl(item.documentationUrl || item.link)"
                      prepend-icon="mdi-book-open-page-variant"
                      title="Documentation"
                      :href="getSafeExternalUrl(item.documentationUrl || item.link)"
                      target="_blank"
                      rel="noopener noreferrer"
                      @click.stop
                    />
                    <v-list-item
                      v-if="item.updateAvailable && getSafeExternalUrl(item.result?.changelogUrl || item.changelogUrl)"
                      prepend-icon="mdi-history"
                      :title="'Release notes (' + getNewVersion(item) + ')'"
                      :href="getSafeExternalUrl(item.result?.changelogUrl || item.changelogUrl)"
                      target="_blank"
                      rel="noopener noreferrer"
                      @click.stop
                    />
                    <v-list-item
                      v-else-if="getSafeExternalUrl(item.changelogUrl)"
                      prepend-icon="mdi-history"
                      title="Changelog"
                      :href="getSafeExternalUrl(item.changelogUrl)"
                      target="_blank"
                      rel="noopener noreferrer"
                      @click.stop
                    />
                    <v-list-item
                      v-if="getSafeExternalUrl(item.upstreamUrl)"
                      prepend-icon="mdi-code-tags"
                      title="Source code"
                      :href="getSafeExternalUrl(item.upstreamUrl)"
                      target="_blank"
                      rel="noopener noreferrer"
                      @click.stop
                    />
                    <v-list-item
                      v-if="deleteEnabled && canWrite"
                      prepend-icon="mdi-delete"
                      title="Delete container"
                      class="text-error"
                      @click.stop="confirmDelete(item)"
                    />
                  </v-list>
                </v-menu>
              </div>
            </template>

            <template v-slot:no-data>
              <div class="pa-8 text-center text-medium-emphasis">
                <v-icon size="64" class="mb-4 opacity-50">mdi-docker</v-icon>
                <div class="text-title-large">No containers found</div>
                <div class="text-body-medium">Try adjusting your filters</div>
              </div>
            </template>
          </v-data-table>
        </v-card>

    <!-- Slide-over Container Detail Drawer -->
    <container-detail-drawer
      v-model="drawerOpen"
      v-model:tab="drawerTab"
      :container="selectedContainer"
      :compact="compact"
      :width="detailDrawerWidth"
      :can-write="canWrite"
      :delete-enabled="deleteEnabled"
      @update="openUpdateDialog"
      @snooze="openSnoozeDialog"
      @unsnooze="executeUnsnooze"
      @delete="confirmDelete"
    />

    <!-- Delete Confirmation Dialog -->
    <confirm-dialog
      v-model="dialogDelete"
      title="Delete the container?"
      icon="mdi-delete"
      confirm-text="Delete"
      confirm-color="error"
      :max-width="500"
      @confirm="executeDelete"
    >
      Delete <span class="font-weight-bold text-error">{{ containerToDelete?.name }}</span> from the list?<br />
      <span class="text-body-small text-medium-emphasis font-italic">(The real container won't be deleted)</span>
    </confirm-dialog>

    <!-- Snooze Update Dialog -->
    <container-snooze-dialog
      v-model="dialogSnooze"
      :container="containerToSnooze"
      @snoozed="onContainerSnoozed"
    />

    <!-- Update Container Dialog -->
    <container-update-dialog
      v-if="containerToUpdate"
      v-model="dialogUpdate"
      :container="containerToUpdate"
      @updated="onContainerUpdated"
    />

    <!-- Batch Update Dialog -->
    <container-batch-update-dialog
      v-if="dialogBatchUpdate"
      v-model="dialogBatchUpdate"
      :containers="selectedContainers"
      @updated="onBatchUpdated"
    />
  </v-container>
</template>

<script lang="ts">
import ConfirmDialog from "@/components/ConfirmDialog.vue";
import ContainerCompactSummary from "@/components/ContainerCompactSummary.vue";
import ContainerDetailDrawer from "@/components/ContainerDetailDrawer.vue";
import ContainerFilter from "@/components/ContainerFilter.vue";
import ContainerSnoozeDialog from "@/components/ContainerSnoozeDialog.vue";
import ContainerUpdateDialog from "@/components/ContainerUpdateDialog.vue";
import ContainerBatchUpdateDialog from "@/components/ContainerBatchUpdateDialog.vue";
import IconRenderer from "@/components/IconRenderer.vue";
import {
  deleteContainer,
  getAllContainers,
  unsnoozeContainer,
} from "@/services/container";
import { getRegistryProviderIcon } from "@/services/registry";
import { eventService } from "@/services/event";
import { copyAndNotify } from "@/services/clipboard";
import { getSafeExternalUrl, getUpstreamTooltip } from "@/services/url";
import {
  formatCurrentVersion,
  formatNewVersion,
  formatSnoozedVersion,
  FormattedCurrentVersion,
  FormattedNewVersion,
  FormattedSnoozedVersion,
  VersionContainerLike,
  VersionFilters,
} from "@/services/version";
import { defineComponent } from "vue";
import { useLayout } from "vuetify";
import { useItemsPerPage } from "@/composables/useItemsPerPage";
import { useCurrentUser } from "@/composables/useCurrentUser";

export default defineComponent({
  components: {
    ConfirmDialog,
    ContainerCompactSummary,
    ContainerDetailDrawer,
    ContainerFilter,
    ContainerSnoozeDialog,
    ContainerUpdateDialog,
    ContainerBatchUpdateDialog,
    IconRenderer,
  },

  setup() {
    const { mainRect } = useLayout();
    const { itemsPerPage } = useItemsPerPage();
    const { currentUser, canWrite, ensureCurrentUser } = useCurrentUser();
    return { mainRect, itemsPerPage, currentUser, canWrite, ensureCurrentUser };
  },

  data() {
    return {
      containers: [] as any[],
      registrySelected: "",
      watcherSelected: "",
      stackSelected: "",
      searchQuery: "",
      updateKindSelected: [] as string[],
      updateAvailableSelected: false,
      groupByLabel: "",
      oldestFirst: false,
      
      drawerOpen: false,
      selectedContainer: null as any,
      drawerTab: "triggers",
      
      deleteEnabled: false,
      dialogDelete: false,
      containerToDelete: null as any,

      dialogSnooze: false,
      containerToSnooze: null as any,

      dialogUpdate: false,
      containerToUpdate: null as any,

      selectedIds: [] as string[],
      dialogBatchUpdate: false,
    };
  },

  watch: {
    containers() {
      // The list was replaced (initial load, refresh, removal): drop selected
      // containers that disappeared or no longer have an update. In-place SSE
      // updates do not reach this shallow watcher and prune explicitly.
      this.pruneSelection();
    },
  },

  created() {
    this._onSseContainerAdded = this.onSseContainerAdded.bind(this);
    this._onSseContainerUpdated = this.onSseContainerUpdated.bind(this);
    this._onSseContainerRemoved = this.onSseContainerRemoved.bind(this);
    this._onSseContainerReport = this.onSseContainerReport.bind(this);
    this._onSseWatchStop = this.onSseWatchStop.bind(this);
  },

  async mounted() {
    eventService.on("wud:container-added", this._onSseContainerAdded);
    eventService.on("wud:container-updated", this._onSseContainerUpdated);
    eventService.on("wud:container-removed", this._onSseContainerRemoved);
    eventService.on("wud:container-report", this._onSseContainerReport);
    eventService.on("wud:watch-stop", this._onSseWatchStop);
    this.deleteEnabled = this.$serverConfig?.feature?.delete || false;
    await this.ensureCurrentUser();
  },

  unmounted() {
    eventService.off("wud:container-added", this._onSseContainerAdded);
    eventService.off("wud:container-updated", this._onSseContainerUpdated);
    eventService.off("wud:container-removed", this._onSseContainerRemoved);
    eventService.off("wud:container-report", this._onSseContainerReport);
    eventService.off("wud:watch-stop", this._onSseWatchStop);
  },
  computed: {
    compact(): boolean {
      return this.$vuetify.display.xs;
    },
    detailDrawerWidth(): number {
      const width = this.$vuetify.display.width;
      const railWidth = this.compact ? this.mainRect.left : 0;
      return Math.min(width - railWidth, 640);
    },
    headers() {
      const columns = [
        {
          title: "Watcher",
          key: "watcher",
          value: (item: any) => item.watcher || "",
          sortable: true,
        },
        {
          title: "Registry",
          key: "registry",
          value: (item: any) => item.image?.registry?.name || "",
          sortable: true,
        },
        {
          title: "Stack",
          key: "stack",
          value: (item: any) => item.stack || "",
          sortable: true,
        },
        {
          title: "Container",
          key: "displayName",
          value: (item: any) => item.displayName || item.name || "",
          sortable: true,
        },
        {
          title: "Version",
          key: "currentVersion",
          value: (item: any) => item.image?.tag?.value || "",
          sortRaw: (a: any, b: any) => {
            const aVer = this.getCurrentVersion(a);
            const bVer = this.getCurrentVersion(b);
            const cmp = aVer.primary.localeCompare(bVer.primary, undefined, { numeric: true });
            if (cmp !== 0) return cmp;
            return (aVer.secondary || "").localeCompare(bVer.secondary || "", undefined, {
              numeric: true,
            });
          },
          sortable: true,
        },
        {
          title: "Update",
          key: "update",
          value: (item: any) => (item.updateAvailable ? this.getNewVersion(item) : ""),
          sortRaw: (a: any, b: any) => {
            const aVal = a.updateAvailable ? (this.getFormattedNewVersion(a).primary || "1") : "";
            const bVal = b.updateAvailable ? (this.getFormattedNewVersion(b).primary || "1") : "";
            if (!aVal && !bVal) return 0;
            if (!aVal) return 1;
            if (!bVal) return -1;
            return aVal.localeCompare(bVal, undefined, { numeric: true });
          },
          sortable: true,
        },
        {
          title: "Actions",
          key: "actions",
          sortable: false,
          align: "end",
        },
      ];
      if (!this.compact) return columns;
      return [
        ...(this.canWrite ? [{ key: "data-table-select", width: 40, headerProps: { class: "compact-select-header" }, cellProps: { role: "cell" } }] : []),
        ...(this.groupByLabel ? [{
          key: "data-table-group",
          width: 0,
          headerProps: { class: "d-none" },
          cellProps: { class: "d-none" },
        }] : []),
        ...columns
          .filter(({ key }) => key === "displayName" || key === "actions")
          .map((column) => column.key === "actions"
            ? { ...column, title: "", width: 40, cellProps: { class: "compact-actions-cell", role: "cell" } }
            : { ...column, cellProps: { class: "compact-summary-cell", role: "cell" } }),
      ];
    },
    groupBy() {
      if (this.groupByLabel) {
        return [{ key: "containerGroup", order: "asc" }];
      }
      return [];
    },
    allContainerLabels() {
      const allLabels = this.containers.reduce((acc, container) => {
        return [...acc, ...Object.keys(container.labels ?? {})];
      }, []);
      return [...new Set(allLabels)].sort();
    },
    registries() {
      return [...new Set(this.containers.map((c) => c.image?.registry?.name).filter(Boolean).sort())];
    },
    watchers() {
      return [...new Set(this.containers.map((c) => c.watcher).sort())];
    },
    stacks() {
      const allStacks = this.containers
        .map((c) => c.stack)
        .filter((s) => Boolean(s));
      return [...new Set(allStacks)].sort();
    },
    updateCount() {
      return this.containers.filter((c) => c.updateAvailable).length;
    },
    updateKinds() {
      const kinds: string[] = [];
      this.containers
        .filter((c) => c.updateAvailable)
        .forEach((c) => {
          if (c.updateKind?.kind === "digest") {
            kinds.push("digest");
          }
          if (
            c.updateKind?.semverDiff &&
            c.updateKind.semverDiff !== "unknown"
          ) {
            kinds.push(c.updateKind.semverDiff);
          }
          kinds.push(...Object.keys(c.result?.candidates || {}));
        });
      return [...new Set(kinds)].sort();
    },
    selectedContainers(): any[] {
      const selected = new Set(this.selectedIds);
      return this.containers.filter((c: any) => selected.has(c.id) && this.isSelectable(c));
    },
    selectedStacks(): string[] {
      return [...new Set(this.selectedContainers.map((c: any) => c.stack).filter(Boolean))] as string[];
    },
    // Stacks are scoped per watcher: two watchers may each run a stack with
    // the same name, and those must not cross-select each other's containers.
    stackCompletionCandidates(): any[] {
      const stackKeys = new Set(
        this.selectedContainers.filter((c: any) => c.stack).map((c: any) => this.stackKey(c)),
      );
      if (stackKeys.size === 0) return [];
      const selected = new Set(this.selectedIds);
      return this.containers.filter(
        (c: any) =>
          c.stack && stackKeys.has(this.stackKey(c)) && !selected.has(c.id) && this.isSelectable(c),
      );
    },
    containersFiltered() {
      return this.containers
        .filter((c) => (this.registrySelected ? this.registrySelected === c.image?.registry?.name : true))
        .filter((c) => (this.watcherSelected ? this.watcherSelected === c.watcher : true))
        .filter((c) => (this.stackSelected ? this.stackSelected === c.stack : true))
        .filter((c) => {
          if (!this.updateKindSelected.length) return true;
          return this.updateKindSelected.some((kind: string) =>
            kind === "digest"
              ? c.updateKind?.kind === "digest"
              : c.updateKind?.semverDiff === kind || Boolean(c.result?.candidates?.[kind]),
          );
        })
        .filter((c) => (this.updateAvailableSelected ? c.updateAvailable : true))
        .filter((c) => {
          if (!this.searchQuery) return true;
          const q = this.searchQuery.toLowerCase().trim();
          return (
            (c.displayName && c.displayName.toLowerCase().includes(q)) ||
            (c.name && c.name.toLowerCase().includes(q)) ||
            (c.stack && c.stack.toLowerCase().includes(q)) ||
            (c.image?.name && c.image.name.toLowerCase().includes(q)) ||
            (c.image?.tag?.value && c.image.tag.value.toLowerCase().includes(q)) ||
            (c.image?.version && c.image.version.toLowerCase().includes(q)) ||
            (c.result?.version && c.result.version.toLowerCase().includes(q)) ||
            (c.image?.upstream?.name && c.image.upstream.name.toLowerCase().includes(q)) ||
            (c.image?.upstream?.ref && c.image.upstream.ref.toLowerCase().includes(q)) ||
            (c.watcher && c.watcher.toLowerCase().includes(q))
          );
        })
        .map((c) => ({
          ...c,
          containerGroup: this.groupByLabel
            ? (c.labels && c.labels[this.groupByLabel] !== undefined && c.labels[this.groupByLabel] !== null && c.labels[this.groupByLabel] !== ""
                ? String(c.labels[this.groupByLabel])
                : "(empty)")
            : "",
        }))
        .sort((a, b) => {
          if (this.groupByLabel) {
            if (a.containerGroup !== b.containerGroup) {
              if (a.containerGroup === "(empty)") return 1;
              if (b.containerGroup === "(empty)") return -1;
              return a.containerGroup.localeCompare(b.containerGroup);
            }
          }
          const getImageDate = (item: any) => new Date(item.image?.created || 0);
          if (this.oldestFirst) return (getImageDate(a) as any) - (getImageDate(b) as any);
          return (a.displayName || a.name || "").localeCompare(b.displayName || b.name || "");
        });
    },
  },

  methods: {
    getRegistryProviderIcon,
    getSafeExternalUrl,
    getUpstreamTooltip,

    openContainerDrawer(container: any) {
      this.selectedContainer = container;
      if (container.error && !container.updateAvailable) {
        this.drawerTab = "error";
      } else {
        this.drawerTab = container.result ? "update" : "triggers";
      }
      this.drawerOpen = true;
    },

    onRowClick(event: any, row: any) {
      // Clicking the selection checkbox must not open the drawer
      if (event?.target?.closest?.(".v-selection-control")) {
        return;
      }
      const item = row?.item?.raw || row?.item || row;
      if (item) {
        this.openContainerDrawer(item);
      }
    },

    // Batch updates are for plain available updates: cool-down overrides and
    // snoozed versions stay on the single-container update dialog.
    isSelectable(container: any): boolean {
      return Boolean(
        container?.updateAvailable && !container.isCoolingDown && !container.isSnoozed,
      );
    },

    stackKey(container: any): string {
      return `${container.watcher ?? ""}/${container.stack}`;
    },

    pruneSelection() {
      if (this.selectedIds.length === 0) return;
      const selectable = new Set(
        this.containers.filter((c: any) => this.isSelectable(c)).map((c: any) => c.id),
      );
      const pruned = this.selectedIds.filter((id) => selectable.has(id));
      if (pruned.length !== this.selectedIds.length) {
        this.selectedIds = pruned;
      }
    },

    addStacksToSelection() {
      const ids = this.stackCompletionCandidates.map((c: any) => c.id);
      this.selectedIds = [...new Set([...this.selectedIds, ...ids])];
    },

    clearSelection() {
      this.selectedIds = [];
    },

    openBatchUpdateDialog() {
      if (this.selectedContainers.length === 0) return;
      this.dialogBatchUpdate = true;
    },

    async onBatchUpdated() {
      this.clearSelection();
      await this.refreshContainers();
    },
    
    getVersionFilters(): VersionFilters {
      return ((this as unknown as { $filters?: VersionFilters }).$filters) || {};
    },

    getCurrentVersion(container: VersionContainerLike): FormattedCurrentVersion {
      return formatCurrentVersion(container);
    },

    getFormattedNewVersion(container: VersionContainerLike): FormattedNewVersion {
      return formatNewVersion(container, 15, this.getVersionFilters());
    },

    getNewVersion(container: VersionContainerLike): string {
      return this.getFormattedNewVersion(container).primary;
    },

    getNewVersionTooltip(container: VersionContainerLike): string {
      const formatted = this.getFormattedNewVersion(container);
      if (formatted.isDigest) {
        if (formatted.isRebuild) {
          return formatted.fullDigest
            ? `Same version rebuilt (${formatted.fullDigest}) — click to copy`
            : "Same version rebuilt — click to copy";
        }
        if (formatted.secondary) {
          return formatted.fullDigest
            ? `${formatted.primary} (${formatted.fullDigest}) — click to copy`
            : `${formatted.primary} — click to copy`;
        }
        return formatted.fullDigest
          ? `${formatted.fullDigest} — click to copy`
          : "Copy to clipboard";
      }
      if (formatted.versionTooltip) {
        return `${formatted.versionTooltip} — click to copy`;
      }
      return "Copy to clipboard";
    },

    getSnoozedVersion(container: VersionContainerLike): FormattedSnoozedVersion {
      return formatSnoozedVersion(container, 15, this.getVersionFilters());
    },

    getSemverDiffColor(semverDiff?: string) {
      switch (semverDiff) {
        case "major":
          return "error";
        case "minor":
          return "warning";
        case "patch":
          return "success";
        default:
          return "info";
      }
    },

    getCompactStatus(container: VersionContainerLike & { updateAvailable?: boolean; isSnoozed?: boolean; isCoolingDown?: boolean; error?: { message: string } }) {
      if (container.updateAvailable) return undefined;
      const { label } = this.getSnoozedVersion(container);
      if (container.isSnoozed || label) {
        return { label: label ? `Snoozed (${label})` : "Snoozed", color: "warning" as const };
      }
      if (container.isCoolingDown) {
        return { label: "Cooling down", color: "info" as const };
      }
      return container.error ? undefined : { label: "Up to date" };
    },

    getNewVersionClass(container: any) {
      return this.getSemverDiffColor(container.updateKind?.semverDiff);
    },

    getOtherUpdateCandidates(container: any) {
      const candidates = container.result?.candidates || {};
      return ["major", "minor", "patch"]
        .filter((kind) => candidates[kind] && candidates[kind] !== container.result?.tag)
        .map((kind) => ({ kind, tag: candidates[kind] }));
    },

    async copyToClipboard(kind: string, value: string) {
      await copyAndNotify(this.$eventBus, kind, value);
    },

    confirmDelete(container: any) {
      this.containerToDelete = container;
      this.dialogDelete = true;
    },

    async executeDelete() {
      if (!this.containerToDelete) return;
      this.dialogDelete = false;
      try {
        await deleteContainer(this.containerToDelete.id);
        this.containers = this.containers.filter((c) => c.id !== this.containerToDelete.id);
        if (this.selectedContainer && this.selectedContainer.id === this.containerToDelete.id) {
          this.drawerOpen = false;
          this.selectedContainer = null;
        }
      } catch (e: any) {
        this.$eventBus.emit("notify", `Error when trying to delete the container (${e.message})`, "error");
      }
      this.containerToDelete = null;
    },

    upsertContainer(container: any) {
      if (!container || !container.id) return;
      const idx = this.containers.findIndex((c) => c.id === container.id);
      if (idx !== -1) {
        this.containers[idx] = { ...this.containers[idx], ...container };
      } else {
        this.containers.push(container);
      }
      // In-place mutation: the shallow `containers` watcher does not fire
      this.pruneSelection();
      if (this.selectedContainer && this.selectedContainer.id === container.id) {
        this.selectedContainer = { ...this.selectedContainer, ...container };
      }
    },

    onSseContainerAdded(container: any) {
      this.upsertContainer(container);
    },

    onSseContainerUpdated(container: any) {
      this.upsertContainer(container);
    },

    onSseContainerRemoved(container: any) {
      const id = typeof container === "string" ? container : container?.id;
      if (!id) return;
      this.containers = this.containers.filter((c) => c.id !== id);
      if (this.selectedContainer && this.selectedContainer.id === id) {
        this.drawerOpen = false;
        this.selectedContainer = null;
      }
    },

    onSseContainerReport(report: any) {
      if (report?.container) {
        this.onSseContainerUpdated(report.container);
      } else if (report?.id) {
        this.onSseContainerUpdated(report);
      }
    },

    async onSseWatchStop() {
      await this.refreshContainers();
    },

    async refreshContainers() {
      try {
        this.containers = (await getAllContainers()) || [];
      } catch (e: any) {
        this.$eventBus?.emit(
          "notify",
          `Error when trying to refresh containers (${e.message})`,
          "error",
        );
      }
    },

    openUpdateDialog(container: any) {
      this.containerToUpdate = container;
      this.dialogUpdate = true;
    },

    async onContainerUpdated() {
      await this.refreshContainers();
    },

    openSnoozeDialog(container: any) {
      this.containerToSnooze = container;
      this.dialogSnooze = true;
    },

    onContainerSnoozed(updated: any) {
      this.containers = this.containers.map((c) =>
        c.id === updated.id ? { ...c, ...updated } : c,
      );
      if (this.selectedContainer && this.selectedContainer.id === updated.id) {
        this.selectedContainer = { ...this.selectedContainer, ...updated };
      }
      this.containerToSnooze = null;
    },

    async executeUnsnooze(container: any) {
      if (!container) return;
      try {
        const updated = await unsnoozeContainer(container.id);
        this.containers = this.containers.map((c) =>
          c.id === updated.id ? { ...c, ...updated } : c,
        );
        if (this.selectedContainer && this.selectedContainer.id === updated.id) {
          this.selectedContainer = { ...this.selectedContainer, ...updated };
        }
        this.$eventBus.emit("notify", "Update unsnoozed successfully");
      } catch (e: any) {
        this.$eventBus.emit(
          "notify",
          `Failed to unsnooze update (${e.message})`,
          "error",
        );
      }
    },

    onRegistryChanged(val: string) { this.registrySelected = val; this.updateQueryParams(); },
    onWatcherChanged(val: string) { this.watcherSelected = val; this.updateQueryParams(); },
    onStackChanged(val: string) { this.stackSelected = val; this.updateQueryParams(); },
    onStackChipClick(stackName: string) {
      this.stackSelected = this.stackSelected === stackName ? "" : stackName;
      this.updateQueryParams();
    },
    onSearchChanged(val: string) { this.searchQuery = val; },
    onUpdateAvailableChanged() { this.updateAvailableSelected = !this.updateAvailableSelected; this.updateQueryParams(); },
    onOldestFirstChanged() { this.oldestFirst = !this.oldestFirst; this.updateQueryParams(); },
    onGroupByLabelChanged(val: string) { this.groupByLabel = val; this.updateQueryParams(); },
    onUpdateKindChanged(val: string[]) { this.updateKindSelected = val ?? []; this.updateQueryParams(); },
    
    onResetFilters() {
      this.registrySelected = "";
      this.watcherSelected = "";
      this.stackSelected = "";
      this.searchQuery = "";
      this.updateKindSelected = [];
      this.groupByLabel = "";
      this.updateAvailableSelected = false;
      this.oldestFirst = false;
      this.updateQueryParams();
    },

    updateQueryParams() {
      const query: any = {};
      if (this.registrySelected) query["registry"] = this.registrySelected;
      if (this.watcherSelected) query["watcher"] = this.watcherSelected;
      if (this.stackSelected) query["stack"] = this.stackSelected;
      if (this.updateKindSelected.length) query["update-kind"] = this.updateKindSelected.join(",");
      if (this.updateAvailableSelected) query["update-available"] = String(this.updateAvailableSelected);
      if (this.oldestFirst) query["oldest-first"] = String(this.oldestFirst);
      if (this.groupByLabel) query["group-by-label"] = this.groupByLabel;
      this.$router.push({ query });
    },
    
    
  },

  async beforeRouteEnter(to, from, next) {
    const rs = to.query["registry"];
    const ws = to.query["watcher"];
    const ss = to.query["stack"];
    const uk = to.query["update-kind"];
    const ua = to.query["update-available"];
    const of = to.query["oldest-first"];
    const gl = to.query["group-by-label"];
    
    try {
      const containers = await getAllContainers();
      next((vm: any) => {
        if (rs) vm.registrySelected = rs;
        if (ws) vm.watcherSelected = ws;
        if (ss) vm.stackSelected = ss;
        if (uk) vm.updateKindSelected = String(uk).split(",").filter(Boolean);
        if (ua) vm.updateAvailableSelected = String(ua).toLowerCase() === "true";
        if (of) vm.oldestFirst = String(of).toLowerCase() === "true";
        if (gl) vm.groupByLabel = gl;
        vm.containers = containers;
      });
    } catch (e: any) {
      next((vm: any) => {
        vm.$eventBus.emit("notify", `Error when trying to get the containers (${e.message})`, "error");
      });
    }
  },
});
</script>

<style scoped>
.compact-containers :deep(table) {
  border-collapse: separate;
  border-spacing: 0 6px;
  table-layout: fixed;
}

.compact-containers :deep(table),
.compact-containers :deep(tbody) {
  display: block;
}

.compact-containers :deep(thead),
.compact-containers :deep(.v-data-table-group-header-row) {
  display: table;
  width: 100%;
  table-layout: fixed;
}

/* The compact table no longer stretches its empty row and cell. */
.compact-containers :deep(.v-data-table-rows-no-data),
.compact-containers :deep(.v-data-table-rows-no-data > td) {
  display: block;
  height: auto !important;
}

.compact-containers :deep(th.compact-select-header) {
  padding-inline: 0 !important;
}

.compact-containers :deep(th.compact-select-header .v-selection-control) {
  justify-content: center;
}

.compact-selectable :deep(th.compact-select-header + th:not(.d-none)),
.compact-selectable :deep(th.compact-select-header + th.d-none + th) {
  padding-inline-start: 0;
}

.compact-containers :deep(.v-data-table__tr) {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

.compact-containers :deep(.compact-summary-cell) {
  display: block;
  height: auto !important;
  padding-inline: 12px;
  border-bottom: thin solid rgba(var(--v-border-color), var(--v-border-opacity));
}

.compact-containers :deep(.v-data-table__tr > :is(.v-data-table__td--select-row, .compact-actions-cell)) {
  position: absolute;
  inset-block-start: 0;
  z-index: 1;
  display: flex;
  justify-content: center;
  align-items: center;
  width: 40px !important;
  border-bottom: 0 !important;
  height: 40px;
  padding: 0;
}

.compact-containers :deep(.v-data-table__tr > .v-data-table__td--select-row) {
  inset-inline-start: 0;
}

.compact-containers :deep(.compact-actions-cell) {
  inset-inline-end: 0;
}

.compact-containers :deep(.summary-name) {
  padding-inline-end: 28px;
}

.compact-selectable :deep(.summary-name) {
  padding-inline-start: 28px;
}

.compact-containers :deep(.v-data-table__wrapper),
.compact-containers :deep(.v-table__wrapper) {
  padding-inline: 8px;
}

.compact-containers :deep(.v-data-table-footer) {
  flex-wrap: wrap;
  padding-inline: 4px;
}

.compact-containers .group-header-cell > div {
  flex-wrap: wrap;
  overflow-wrap: anywhere;
}

.cursor-pointer {
  cursor: pointer;
}

.compact-action-group {
  display: contents;
}

.source-link-btn {
  color: rgba(var(--v-theme-on-surface), 0.68);
  transition: color 0.15s ease;
}

.source-link-btn:hover,
.source-link-btn:focus-visible {
  color: rgb(var(--v-theme-primary));
}

.version-subtext {
  max-width: 160px;
  font-variant-numeric: tabular-nums;
  line-height: 1.25;
}

.selection-bar {
  background: linear-gradient(90deg, rgba(var(--v-theme-primary), 0.1) 0%, rgba(var(--v-theme-primary), 0.03) 100%);
  border-bottom: 1px solid rgba(var(--v-theme-primary), 0.12);
  gap: 4px;
}

/* Group header styling with theme-aware accent and gradient */
.group-header-cell {
  background: linear-gradient(90deg, rgba(var(--v-theme-primary), 0.08) 0%, rgba(var(--v-theme-primary), 0.02) 100%);
  border-left: 3px solid rgb(var(--v-theme-primary)) !important;
  border-bottom: 1px solid rgba(var(--v-theme-primary), 0.12) !important;
  transition: background 0.2s ease;
  user-select: none;
}

.group-label-name {
  color: rgb(var(--v-theme-primary));
  letter-spacing: 0.04em;
  opacity: 0.9;
}

.group-label-value {
  color: rgba(var(--v-theme-on-surface), 0.95);
}

.group-chevron {
  transition: transform 0.2s ease;
}

:deep(.v-data-table tbody tr.v-data-table-group-header-row) {
  cursor: pointer;
}

:deep(.v-data-table tbody tr.v-data-table-group-header-row:hover) {
  transform: none;
  box-shadow: none;
}

:deep(.v-data-table tbody tr.v-data-table-group-header-row:hover .group-header-cell) {
  background: linear-gradient(90deg, rgba(var(--v-theme-primary), 0.15) 0%, rgba(var(--v-theme-primary), 0.05) 100%);
}

/* Add micro-animation and pointer cursor for hover on standard rows */
:deep(.v-data-table tbody tr:not(.v-data-table-group-header-row)) {
  cursor: pointer;
  transition: background-color 0.25s cubic-bezier(0.16, 1, 0.3, 1), transform 0.25s ease;
}

:deep(.v-data-table tbody tr:not(.v-data-table-group-header-row):hover) {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
  z-index: 1;
  position: relative;
}

/* Subtle icon bounce on hover */
:deep(.v-data-table tbody tr:hover .icon-renderer) {
  transform: scale(1.1);
  transition: transform 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
}
</style>