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
                  :icon="getRegistryProviderIcon(item.image?.registry?.name || '')"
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
                :name="item.displayName || item.name || ''"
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
import { defineComponent, ref } from "vue";
import { useLayout } from "vuetify";
import { useItemsPerPage } from "@/composables/useItemsPerPage";
import { useCurrentUser } from "@/composables/useCurrentUser";
import {
  applyParsedFilterQuery,
  parseFilterQuery,
  useContainerFilters,
  type ContainerFilterQueryState,
} from "@/composables/useContainerFilters";
import { getErrorMessage } from "@/utils/error";
import type { Container, ContainerReportEvent, EventBus, SseEventCallback } from "@/types";

type ContainerRowWrapper = { raw?: Container };
type ContainerRowClickArg =
  | { item?: ContainerRowWrapper | Container }
  | Container
  | null
  | undefined;

interface ContainersRouteVm extends Partial<ContainerFilterQueryState> {
  containers: Container[];
  $eventBus: EventBus;
}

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
    const containers = ref<Container[]>([]);
    const filters = useContainerFilters(containers);
    return {
      mainRect,
      itemsPerPage,
      currentUser,
      canWrite,
      ensureCurrentUser,
      containers,
      ...filters,
    };
  },

  data() {
    return {
      drawerOpen: false,
      selectedContainer: null as Container | null,
      drawerTab: "triggers",
      
      deleteEnabled: false,
      dialogDelete: false,
      containerToDelete: null as Container | null,

      dialogSnooze: false,
      containerToSnooze: null as Container | null,

      dialogUpdate: false,
      containerToUpdate: null as Container | null,

      selectedIds: [] as string[],
      dialogBatchUpdate: false,

      sseHandlers: null as {
        added: SseEventCallback<Container>;
        updated: SseEventCallback<Container>;
        removed: SseEventCallback<string | { id?: string } | null | undefined>;
        report: SseEventCallback<ContainerReportEvent | Container | null | undefined>;
        watchStop: SseEventCallback<unknown>;
      } | null,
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

  async mounted() {
    this.sseHandlers = {
      added: (c) => this.onSseContainerAdded(c),
      updated: (c) => this.onSseContainerUpdated(c),
      removed: (c) => this.onSseContainerRemoved(c),
      report: (r) => this.onSseContainerReport(r),
      watchStop: () => this.onSseWatchStop(),
    };
    eventService.on("wud:container-added", this.sseHandlers.added);
    eventService.on("wud:container-updated", this.sseHandlers.updated);
    eventService.on("wud:container-removed", this.sseHandlers.removed);
    eventService.on("wud:container-report", this.sseHandlers.report);
    eventService.on("wud:watch-stop", this.sseHandlers.watchStop);
    this.deleteEnabled = this.$serverConfig?.feature?.delete || false;
    await this.ensureCurrentUser();
  },

  unmounted() {
    if (this.sseHandlers) {
      eventService.off("wud:container-added", this.sseHandlers.added);
      eventService.off("wud:container-updated", this.sseHandlers.updated);
      eventService.off("wud:container-removed", this.sseHandlers.removed);
      eventService.off("wud:container-report", this.sseHandlers.report);
      eventService.off("wud:watch-stop", this.sseHandlers.watchStop);
    }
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
          value: (item: Container) => item.watcher || "",
          sortable: true,
        },
        {
          title: "Registry",
          key: "registry",
          value: (item: Container) => item.image?.registry?.name || "",
          sortable: true,
        },
        {
          title: "Stack",
          key: "stack",
          value: (item: Container) => item.stack || "",
          sortable: true,
        },
        {
          title: "Container",
          key: "displayName",
          value: (item: Container) => item.displayName || item.name || "",
          sortable: true,
        },
        {
          title: "Version",
          key: "currentVersion",
          value: (item: Container) => item.image?.tag?.value || "",
          sortRaw: (a: Container, b: Container) => {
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
          value: (item: Container) => (item.updateAvailable ? this.getNewVersion(item) : ""),
          sortRaw: (a: Container, b: Container) => {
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
          align: "end" as const,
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
    selectedContainers(): Container[] {
      const selected = new Set(this.selectedIds);
      return this.containers.filter((c) => selected.has(c.id) && this.isSelectable(c));
    },
    selectedStacks(): string[] {
      return [...new Set(this.selectedContainers.map((c) => c.stack).filter(Boolean))] as string[];
    },
    // Stacks are scoped per watcher: two watchers may each run a stack with
    // the same name, and those must not cross-select each other's containers.
    stackCompletionCandidates(): Container[] {
      const stackKeys = new Set(
        this.selectedContainers.filter((c) => c.stack).map((c) => this.stackKey(c)),
      );
      if (stackKeys.size === 0) return [];
      const selected = new Set(this.selectedIds);
      return this.containers.filter(
        (c) =>
          c.stack && stackKeys.has(this.stackKey(c)) && !selected.has(c.id) && this.isSelectable(c),
      );
    },
  },

  methods: {
    getRegistryProviderIcon,
    getSafeExternalUrl,
    getUpstreamTooltip,

    openContainerDrawer(container: Container) {
      this.selectedContainer = container;
      if (container.error && !container.updateAvailable) {
        this.drawerTab = "error";
      } else {
        this.drawerTab = container.result ? "update" : "triggers";
      }
      this.drawerOpen = true;
    },

    onRowClick(event: Event | null | undefined, row: ContainerRowClickArg) {
      // Clicking the selection checkbox must not open the drawer
      const target = event?.target as Element | null | undefined;
      if (target?.closest?.(".v-selection-control")) {
        return;
      }
      let item: Container | undefined;
      if (row && typeof row === "object" && "item" in row && row.item) {
        const inner = row.item;
        if (typeof inner === "object" && inner !== null) {
          if ("raw" in inner && inner.raw) {
            item = inner.raw as Container;
          } else if ("id" in inner && typeof inner.id === "string") {
            item = inner as Container;
          }
        }
      } else if (row && typeof row === "object" && "id" in row) {
        item = row as Container;
      }
      if (item) {
        this.openContainerDrawer(item);
      }
    },

    // Batch updates are for plain available updates: cool-down overrides and
    // snoozed versions stay on the single-container update dialog.
    isSelectable(container: Container | null | undefined): boolean {
      return Boolean(
        container?.updateAvailable && !container.isCoolingDown && !container.isSnoozed,
      );
    },

    stackKey(container: Container): string {
      return `${container.watcher ?? ""}/${container.stack}`;
    },

    pruneSelection() {
      if (this.selectedIds.length === 0) return;
      const selectable = new Set(
        this.containers.filter((c) => this.isSelectable(c)).map((c) => c.id),
      );
      const pruned = this.selectedIds.filter((id) => selectable.has(id));
      if (pruned.length !== this.selectedIds.length) {
        this.selectedIds = pruned;
      }
    },

    addStacksToSelection() {
      const ids = this.stackCompletionCandidates.map((c) => c.id);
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

    getNewVersionClass(container: Container) {
      return this.getSemverDiffColor(container.updateKind?.semverDiff);
    },

    getOtherUpdateCandidates(container: Container) {
      const candidates = container.result?.candidates || {};
      return ["major", "minor", "patch"]
        .filter((kind) => candidates[kind] && candidates[kind] !== container.result?.tag)
        .map((kind) => ({ kind, tag: candidates[kind] }));
    },

    async copyToClipboard(kind: string, value: string) {
      await copyAndNotify(this.$eventBus, kind, value);
    },

    confirmDelete(container: Container) {
      this.containerToDelete = container;
      this.dialogDelete = true;
    },

    async executeDelete() {
      if (!this.containerToDelete) return;
      const targetId = this.containerToDelete.id;
      this.dialogDelete = false;
      try {
        await deleteContainer(targetId);
        this.containers = this.containers.filter((c) => c.id !== targetId);
        if (this.selectedContainer && this.selectedContainer.id === targetId) {
          this.drawerOpen = false;
          this.selectedContainer = null;
        }
      } catch (e: unknown) {
        this.$eventBus.emit(
          "notify",
          `Error when trying to delete the container (${getErrorMessage(e)})`,
          "error",
        );
      }
      this.containerToDelete = null;
    },

    upsertContainer(container: Container | null | undefined) {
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

    onSseContainerAdded(container: Container) {
      this.upsertContainer(container);
    },

    onSseContainerUpdated(container: Container) {
      this.upsertContainer(container);
    },

    onSseContainerRemoved(container: string | { id?: string } | null | undefined) {
      const id = typeof container === "string" ? container : container?.id;
      if (!id) return;
      this.containers = this.containers.filter((c) => c.id !== id);
      if (this.selectedContainer && this.selectedContainer.id === id) {
        this.drawerOpen = false;
        this.selectedContainer = null;
      }
    },

    onSseContainerReport(report: ContainerReportEvent | Container | null | undefined) {
      if (
        report &&
        "container" in report &&
        report.container &&
        typeof report.container === "object" &&
        "id" in report.container
      ) {
        this.onSseContainerUpdated(report.container as Container);
      } else if (report && "id" in report && typeof report.id === "string") {
        this.onSseContainerUpdated(report as Container);
      }
    },

    async onSseWatchStop() {
      await this.refreshContainers();
    },

    async refreshContainers() {
      try {
        this.containers = (await getAllContainers()) || [];
      } catch (e: unknown) {
        this.$eventBus?.emit(
          "notify",
          `Error when trying to refresh containers (${getErrorMessage(e)})`,
          "error",
        );
      }
    },

    openUpdateDialog(container: Container) {
      this.containerToUpdate = container;
      this.dialogUpdate = true;
    },

    async onContainerUpdated() {
      await this.refreshContainers();
    },

    openSnoozeDialog(container: Container) {
      this.containerToSnooze = container;
      this.dialogSnooze = true;
    },

    onContainerSnoozed(updated: Container) {
      this.containers = this.containers.map((c) =>
        c.id === updated.id ? { ...c, ...updated } : c,
      );
      if (this.selectedContainer && this.selectedContainer.id === updated.id) {
        this.selectedContainer = { ...this.selectedContainer, ...updated };
      }
      this.containerToSnooze = null;
    },

    async executeUnsnooze(container: Container | null | undefined) {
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
      } catch (e: unknown) {
        this.$eventBus.emit(
          "notify",
          `Failed to unsnooze update (${getErrorMessage(e)})`,
          "error",
        );
      }
    },

  },

  async beforeRouteEnter(to, from, next) {
    const parsed = parseFilterQuery(to.query);

    try {
      const containers = await getAllContainers();
      next((vm) => {
        const containersVm = vm as unknown as ContainersRouteVm;
        applyParsedFilterQuery(containersVm, parsed);
        containersVm.containers = containers;
      });
    } catch (e: unknown) {
      next((vm) => {
        (vm as unknown as ContainersRouteVm).$eventBus.emit(
          "notify",
          `Error when trying to get the containers (${getErrorMessage(e)})`,
          "error",
        );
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