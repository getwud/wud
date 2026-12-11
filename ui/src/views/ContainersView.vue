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
          <span class="ml-1 text-caption">(+{{ stackCompletionCandidates.length }})</span>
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
                
                <span class="group-label-name text-caption font-weight-bold text-uppercase">
                  {{ groupByLabel }}
                </span>
                
                <span class="mx-2 text-disabled font-weight-light">/</span>
                
                <span 
                  class="group-label-value font-weight-bold text-body-2"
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
                {{ item.raw ? item.raw.watcher : item.watcher }}
              </v-chip>
            </template>
            
            <template #[`item.registry`]="{ item }">
              <div class="d-flex align-center">
                <IconRenderer 
                  :icon="getRegistryProviderIcon(item.raw ? item.raw?.image?.registry?.name : item.image?.registry?.name)"
                  :size="20"
                  :margin-right="8"
                />
                {{ item.raw ? item.raw?.image?.registry?.name : item.image?.registry?.name }}
              </div>
            </template>

            <template #[`item.stack`]="{ item }">
              <v-chip
                v-if="item.raw ? item.raw.stack : item.stack"
                label
                color="secondary"
                variant="tonal"
                size="small"
                class="font-weight-medium cursor-pointer"
                @click.stop="onStackChipClick(item.raw ? item.raw.stack : item.stack)"
                title="Filter by this stack"
              >
                <v-icon start size="small">mdi-layers-outline</v-icon>
                {{ item.raw ? item.raw.stack : item.stack }}
              </v-chip>
              <span v-else class="text-disabled text-caption">-</span>
            </template>

            <template #[`item.displayName`]="{ item }">
              <container-compact-summary
                v-if="compact"
                :name="(item.raw || item).displayName || (item.raw || item).name"
                :icon="(item.raw || item).displayIcon"
                :installed="getCurrentVersion(item.raw || item)"
                :available="(item.raw || item).updateAvailable ? getFormattedNewVersion(item.raw || item) : undefined"
                :update-color="getNewVersionClass(item.raw || item)"
                :status="getCompactStatus(item.raw || item)"
                :watcher="(item.raw || item).watcher"
                :registry="(item.raw || item).image?.registry?.name"
                :stack="(item.raw || item).stack"
                :upstream="(item.raw || item).image?.upstream"
                :release-notes="((item.raw || item).updateAvailable && (item.raw || item).result?.changelogUrl) || (item.raw || item).changelogUrl"
                @open="openContainerDrawer(item.raw || item)"
              />
              <div v-else class="d-flex align-center font-weight-medium">
                <IconRenderer 
                  :icon="(item.raw ? item.raw.displayIcon : item.displayIcon) || 'mdi:docker'"
                  :size="20"
                  :margin-right="8"
                />
                <span>{{ item.raw ? item.raw.displayName : item.displayName }}</span>
                <v-tooltip bottom v-if="item.raw ? item.raw.isOfficial : item.isOfficial">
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
                <v-tooltip bottom v-if="(item.raw || item).image?.upstream">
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
                    {{ (item.raw || item).image.upstream.name }}:{{ (item.raw || item).image.upstream.tag }}.
                    Updates require a rebuild.
                  </span>
                </v-tooltip>
              </div>
            </template>

            <template #[`item.currentVersion`]="{ item }">
              <div class="d-flex flex-column align-start py-1">
                <v-chip label variant="tonal" size="small" class="font-weight-medium">
                  {{ getCurrentVersion(item.raw || item).primary }}
                </v-chip>
                <v-tooltip v-if="getCurrentVersion(item.raw || item).secondary" bottom>
                  <template v-slot:activator="{ props }">
                    <span
                      v-bind="props"
                      class="text-caption text-medium-emphasis text-truncate version-subtext mt-0.5"
                      data-testid="current-version-subtext"
                    >
                      {{ getCurrentVersion(item.raw || item).secondary }}
                    </span>
                  </template>
                  <span class="text-caption">Version: {{ getCurrentVersion(item.raw || item).secondary }}</span>
                </v-tooltip>
              </div>
            </template>

            <template #[`item.update`]="{ item }">
              <template v-if="item.raw ? item.raw.updateAvailable : item.updateAvailable">
                <div class="d-flex flex-column align-start py-1">
                  <div class="d-inline-flex align-center">
                    <v-tooltip bottom>
                      <template v-slot:activator="{ props }">
                        <v-chip
                          label
                          variant="flat"
                          :color="getNewVersionClass(item.raw || item)"
                          size="small"
                          v-bind="props"
                          @click.stop="copyToClipboard('container new version', getFormattedNewVersion(item.raw || item).copyValue)"
                          class="cursor-pointer font-weight-bold"
                        >
                          <v-icon start size="small">mdi-arrow-up-bold</v-icon>
                          {{ getFormattedNewVersion(item.raw || item).primary }}
                        </v-chip>
                      </template>
                      <span class="text-caption">{{ getNewVersionTooltip(item.raw || item) }}</span>
                    </v-tooltip>
                    <v-tooltip
                      bottom
                      v-for="candidate in getOtherUpdateCandidates(item.raw || item)"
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
                      <span class="text-caption">{{ candidate.kind }} update &ndash; copy to clipboard</span>
                    </v-tooltip>
                    <v-tooltip bottom v-if="(item.raw ? item.raw.result?.changelogUrl : item.result?.changelogUrl) || (item.raw ? item.raw.changelogUrl : item.changelogUrl)">
                      <template v-slot:activator="{ props }">
                        <v-btn
                          icon="mdi-history"
                          variant="text"
                          color="secondary"
                          size="small"
                          class="ml-1"
                          :href="(item.raw ? item.raw.result?.changelogUrl : item.result?.changelogUrl) || (item.raw ? item.raw.changelogUrl : item.changelogUrl)"
                          target="_blank"
                          rel="noopener noreferrer"
                          v-bind="props"
                          @click.stop
                          :aria-label="`View release notes for ${getNewVersion(item.raw || item)}`"
                        />
                      </template>
                      <span>View release notes for {{ getNewVersion(item.raw || item) }}</span>
                    </v-tooltip>
                  </div>
                  <v-tooltip v-if="getFormattedNewVersion(item.raw || item).secondary" bottom>
                    <template v-slot:activator="{ props }">
                      <span
                        v-bind="props"
                        class="text-caption text-medium-emphasis text-truncate version-subtext mt-0.5"
                        data-testid="update-version-subtext"
                      >
                        {{ getFormattedNewVersion(item.raw || item).secondary }}
                      </span>
                    </template>
                    <span class="text-caption">{{ getFormattedNewVersion(item.raw || item).fullDigest || getFormattedNewVersion(item.raw || item).secondary }}</span>
                  </v-tooltip>
                  <ContainerClassificationSummary
                    :container="item.raw || item"
                  />
                </div>
              </template>
              <template v-else-if="(item.raw ? item.raw.isSnoozed : item.isSnoozed) || (item.raw ? item.raw.snoozedVersion : item.snoozedVersion)">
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
                      Snoozed ({{ getSnoozedVersion(item.raw || item).label }})
                    </v-chip>
                  </template>
                  <span>
                    Update snoozed{{ getSnoozedVersion(item.raw || item).isShortened ? ` (${getSnoozedVersion(item.raw || item).fullValue})` : '' }}{{ (item.raw ? item.raw.snoozedUntil : item.snoozedUntil) ? ` until ${new Date(item.raw ? item.raw.snoozedUntil : item.snoozedUntil).toLocaleString()}` : ' indefinitely' }}
                  </span>
                </v-tooltip>
              </template>
              <template v-else-if="item.raw ? item.raw.isCoolingDown : item.isCoolingDown">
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
                    Update available but cooling down{{ (item.raw ? item.raw.coolingDownUntil : item.coolingDownUntil) ? ` until ${new Date(item.raw ? item.raw.coolingDownUntil : item.coolingDownUntil).toLocaleString()}` : '' }}
                  </span>
                </v-tooltip>
              </template>
              <span v-else class="text-grey text-caption">Up to date</span>
            </template>

            <template #[`item.actions`]="{ item }">
              <div :class="compact ? 'compact-action-group' : 'd-inline-flex align-center justify-end flex-nowrap'">
                <v-tooltip
                  v-if="!compact && getSafeExternalUrl((item.raw || item).upstreamUrl)"
                  location="bottom"
                >
                  <template v-slot:activator="{ props }">
                    <v-btn
                      icon="mdi-code-tags"
                      variant="text"
                      size="small"
                      class="source-link-btn"
                      :href="getSafeExternalUrl((item.raw || item).upstreamUrl)"
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="source-link-btn"
                      :aria-label="`View source code for ${(item.raw || item).displayName || (item.raw || item).name}`"
                      v-bind="props"
                      @click.stop
                    />
                  </template>
                  <span>{{ getUpstreamTooltip((item.raw || item).upstreamUrl) }}</span>
                </v-tooltip>
                <v-menu location="bottom end">
                  <template v-slot:activator="{ props }">
                    <v-btn
                      icon="mdi-dots-vertical"
                      variant="text"
                      size="small"
                      v-bind="props"
                      @click.stop
                      :aria-label="compact ? `Actions for ${(item.raw || item).displayName || (item.raw || item).name}` : 'Actions'"
                    />
                  </template>
                  <v-list density="compact">
                    <v-list-item
                      v-if="((item.raw ? item.raw.updateAvailable : item.updateAvailable) || (item.raw ? item.raw.isCoolingDown : item.isCoolingDown)) && canWrite"
                      :prepend-icon="(item.raw || item).image?.upstream ? 'mdi-source-branch' : 'mdi-package-down'"
                      :title="(item.raw || item).image?.upstream ? ((item.raw || item).isCoolingDown ? 'Override cooldown & rebuild' : 'Rebuild container') : ((item.raw || item).isCoolingDown ? 'Override cooldown & update' : 'Update container')"
                      class="text-primary"
                      @click.stop="openUpdateDialog(item.raw || item)"
                    />
                    <v-list-item
                      v-if="(item.raw ? item.raw.updateAvailable : item.updateAvailable) && canWrite"
                      prepend-icon="mdi-bell-sleep"
                      title="Snooze update"
                      @click.stop="openSnoozeDialog(item.raw || item)"
                    />
                    <v-list-item
                      v-if="((item.raw ? item.raw.isSnoozed : item.isSnoozed) || (item.raw ? item.raw.snoozedVersion : item.snoozedVersion)) && canWrite"
                      prepend-icon="mdi-bell-ring"
                      title="Unsnooze update"
                      @click.stop="executeUnsnooze(item.raw || item)"
                    />
                    <v-list-item
                      v-if="(item.raw ? item.raw.documentationUrl : item.documentationUrl) || (item.raw ? item.raw.link : item.link)"
                      prepend-icon="mdi-book-open-page-variant"
                      title="Documentation"
                      :href="(item.raw ? item.raw.documentationUrl : item.documentationUrl) || (item.raw ? item.raw.link : item.link)"
                      target="_blank"
                      rel="noopener noreferrer"
                      @click.stop
                    />
                    <v-list-item
                      v-if="(item.raw ? item.raw.updateAvailable : item.updateAvailable) && ((item.raw ? item.raw.result?.changelogUrl : item.result?.changelogUrl) || (item.raw ? item.raw.changelogUrl : item.changelogUrl))"
                      prepend-icon="mdi-history"
                      :title="'Release notes (' + getNewVersion(item.raw || item) + ')'"
                      :href="(item.raw ? item.raw.result?.changelogUrl : item.result?.changelogUrl) || (item.raw ? item.raw.changelogUrl : item.changelogUrl)"
                      target="_blank"
                      rel="noopener noreferrer"
                      @click.stop
                    />
                    <v-list-item
                      v-else-if="item.raw ? item.raw.changelogUrl : item.changelogUrl"
                      prepend-icon="mdi-history"
                      title="Changelog"
                      :href="item.raw ? item.raw.changelogUrl : item.changelogUrl"
                      target="_blank"
                      rel="noopener noreferrer"
                      @click.stop
                    />
                    <v-list-item
                      v-if="getSafeExternalUrl((item.raw || item).upstreamUrl)"
                      prepend-icon="mdi-code-tags"
                      title="Source code"
                      :href="getSafeExternalUrl((item.raw || item).upstreamUrl)"
                      target="_blank"
                      rel="noopener noreferrer"
                      @click.stop
                    />
                    <v-list-item
                      v-if="deleteEnabled && canWrite"
                      prepend-icon="mdi-delete"
                      title="Delete container"
                      class="text-error"
                      @click.stop="confirmDelete(item.raw || item)"
                    />
                  </v-list>
                </v-menu>
              </div>
            </template>

            <template v-slot:no-data>
              <div class="pa-8 text-center text-grey">
                <v-icon size="64" class="mb-4 opacity-50">mdi-docker</v-icon>
                <div class="text-h6">No containers found</div>
                <div class="text-body-2">Try adjusting your filters</div>
              </div>
            </template>
          </v-data-table>
        </v-card>

    <!-- Slide-over Container Detail Drawer -->
    <v-navigation-drawer
      v-model="drawerOpen"
      location="right"
      temporary
      :width="detailDrawerWidth"
      :class="{ 'compact-detail-drawer': compact }"
      class="border-s"
      elevation="16"
    >
      <template v-if="selectedContainer">
        <div class="detail-shell d-flex flex-column h-100">
          <!-- Drawer Header -->
          <v-toolbar flat color="surface" class="detail-toolbar border-b px-2 flex-shrink-0">
            <div class="detail-actions">
              <v-btn
                v-if="(selectedContainer.updateAvailable || selectedContainer.isCoolingDown) && canWrite"
                :icon="selectedContainer.image?.upstream ? 'mdi-source-branch' : 'mdi-package-down'"
                :color="selectedContainer.isCoolingDown ? 'warning' : 'primary'"
                variant="text"
                size="small"
                @click="openUpdateDialog(selectedContainer)"
                :title="selectedContainer.isCoolingDown ? (selectedContainer.image?.upstream ? 'Override cooldown and rebuild' : 'Override cooldown and update') : selectedContainer.image?.upstream ? 'Rebuild from the new upstream version' : 'Update container'"
              ></v-btn>
              <v-btn
                v-if="selectedContainer.updateAvailable && canWrite"
                icon="mdi-bell-sleep"
                color="warning"
                variant="text"
                size="small"
                @click="openSnoozeDialog(selectedContainer)"
                title="Snooze update"
              ></v-btn>
              <v-btn
                v-if="(selectedContainer.isSnoozed || selectedContainer.snoozedVersion) && canWrite"
                icon="mdi-bell-ring"
                color="primary"
                variant="text"
                size="small"
                @click="executeUnsnooze(selectedContainer)"
                title="Unsnooze update"
              ></v-btn>
              <v-btn
                v-if="deleteEnabled && canWrite"
                icon="mdi-delete"
                color="error"
                variant="text"
                size="small"
                @click="confirmDelete(selectedContainer)"
                title="Delete container"
              ></v-btn>
              <v-btn icon="mdi-close" variant="text" size="small" @click="drawerOpen = false" title="Close details"></v-btn>
            </div>
            <div class="detail-heading">
              <IconRenderer
                :icon="selectedContainer.displayIcon || 'mdi:docker'"
                :size="26"
                class="detail-icon flex-shrink-0"
                :class="{ 'mr-3': !compact }"
              />
              <div class="detail-wording" :class="{ 'text-truncate': !compact }">
                <div class="text-subtitle-1 font-weight-bold" :class="{ 'text-truncate': !compact }">
                  {{ selectedContainer.displayName || selectedContainer.name }}
                </div>
                <div class="text-caption text-grey" :class="{ 'text-truncate': !compact }">
                  {{ selectedContainer.image?.registry?.name }} &bull; {{ selectedContainer.watcher }}
                  <template v-if="selectedContainer.stack">
                    &bull; <v-icon size="x-small" class="mr-0.5">mdi-layers-outline</v-icon>{{ selectedContainer.stack }}
                  </template>
                </div>
              </div>
            </div>
          </v-toolbar>

          <!-- Contextual Quick-Links Strip -->
          <div
            v-if="hasSelectedContainerLinks"
            class="px-4 py-2 bg-surface border-b d-flex align-center flex-wrap ga-2 flex-shrink-0"
            data-testid="drawer-quick-links"
          >
            <v-tooltip v-if="selectedContainerUpstreamUrl" location="bottom">
              <template v-slot:activator="{ props }">
                <v-btn
                  variant="tonal"
                  color="primary"
                  size="small"
                  density="comfortable"
                  prepend-icon="mdi-code-tags"
                  append-icon="mdi-open-in-new"
                  class="text-none font-weight-medium"
                  data-testid="drawer-source-link"
                  :href="selectedContainerUpstreamUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  v-bind="props"
                >
                  Source
                </v-btn>
              </template>
              <span>{{ getUpstreamTooltip(selectedContainerUpstreamUrl) }}</span>
            </v-tooltip>
            <v-btn
              v-if="selectedContainerChangelogUrl"
              variant="tonal"
              color="secondary"
              size="small"
              density="comfortable"
              prepend-icon="mdi-history"
              append-icon="mdi-open-in-new"
              class="text-none font-weight-medium"
              data-testid="drawer-changelog-link"
              :href="selectedContainerChangelogUrl"
              target="_blank"
              rel="noopener noreferrer"
            >
              {{ selectedContainer.updateAvailable ? 'Release notes' : 'Changelog' }}
            </v-btn>
            <v-btn
              v-if="selectedContainerDocUrl"
              variant="tonal"
              color="secondary"
              size="small"
              density="comfortable"
              prepend-icon="mdi-book-open-page-variant"
              append-icon="mdi-open-in-new"
              class="text-none font-weight-medium"
              data-testid="drawer-docs-link"
              :href="selectedContainerDocUrl"
              target="_blank"
              rel="noopener noreferrer"
            >
              Docs
            </v-btn>
          </div>

          <!-- Drawer Content Tabs -->
          <v-tabs v-model="drawerTab" color="primary" align-tabs="start" density="compact" class="detail-tabs border-b px-2 bg-surface flex-shrink-0">
            <v-tab value="update" v-if="selectedContainer.result">
              <v-icon start size="small">mdi-package-down</v-icon> Update
            </v-tab>
            <v-tab value="triggers">
              <v-icon start size="small">mdi-bell-ring</v-icon> Triggers
            </v-tab>
            <v-tab value="image">
              <v-icon start size="small">mdi-package-variant-closed</v-icon> Image
            </v-tab>
            <v-tab value="container">
              <IconRenderer :icon="selectedContainer.displayIcon || 'mdi:docker'" :size="16" :margin-right="4" /> Container
            </v-tab>
            <v-tab value="error" v-if="selectedContainer.error">
              <v-icon start size="small" color="error">mdi-alert</v-icon> Error
            </v-tab>
          </v-tabs>

          <!-- Drawer Tab Windows -->
          <div class="detail-body pa-4 flex-grow-1 overflow-y-auto">
            <v-window v-model="drawerTab">
              <v-window-item value="update" v-if="selectedContainer.result">
                <container-update
                  :result="selectedContainer.result"
                  :version-container="selectedContainer"
                  :semver="selectedContainer.image?.tag?.semver"
                  :update-kind="selectedContainer.updateKind"
                  :update-available="selectedContainer.updateAvailable"
                  :is-cooling-down="selectedContainer.isCoolingDown"
                  :cooling-down-until="selectedContainer.coolingDownUntil"
                  :is-snoozed="selectedContainer.isSnoozed"
                  :snoozed-version="selectedContainer.snoozedVersion"
                  :snoozed-until="selectedContainer.snoozedUntil"
                  :upstream="selectedContainer.image?.upstream"
                  :can-write="canWrite"
                  @override-cooldown="openUpdateDialog(selectedContainer)"
                />
              </v-window-item>
              <v-window-item value="triggers">
                <container-triggers
                  :key="selectedContainer.id"
                  :container="selectedContainer"
                />
              </v-window-item>
              <v-window-item value="image">
                <container-image :image="selectedContainer.image" :version-container="selectedContainer" />
              </v-window-item>
              <v-window-item value="container">
                <container-detail :container="selectedContainer" />
              </v-window-item>
              <v-window-item value="error" v-if="selectedContainer.error">
                <container-error :error="selectedContainer.error" />
              </v-window-item>
            </v-window>
          </div>
        </div>
      </template>
    </v-navigation-drawer>

    <!-- Delete Confirmation Dialog -->
    <v-dialog v-model="dialogDelete" width="500">
      <v-card class="text-center rounded-lg">
        <v-toolbar color="error" flat>
          <v-toolbar-title class="text-white">Delete the container?</v-toolbar-title>
        </v-toolbar>
        <v-card-text class="pt-6 pb-6 text-body-1">
          Delete <span class="font-weight-bold text-error">{{ containerToDelete?.name }}</span> from the list?<br />
          <span class="text-caption text-grey font-italic">(The real container won't be deleted)</span>
        </v-card-text>
        <v-card-actions class="justify-center pb-6">
          <v-btn variant="outlined" @click="dialogDelete = false" class="px-6">Cancel</v-btn>
          <v-btn color="error" variant="flat" @click="executeDelete" class="px-6">Delete</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Snooze Update Dialog -->
    <v-dialog v-model="dialogSnooze" width="500">
      <v-card class="rounded-lg">
        <v-toolbar color="primary" flat>
          <v-toolbar-title class="text-white">
            <v-icon start>mdi-bell-sleep</v-icon>
            Snooze update
          </v-toolbar-title>
        </v-toolbar>
        <v-card-text class="pt-4 pb-2 text-body-1">
          <div>
            Snooze update for
            <span class="font-weight-bold">{{ containerToSnooze?.displayName || containerToSnooze?.name }}</span>:
          </div>
          <v-radio-group v-model="snoozeDuration" class="mt-3">
            <v-radio label="Until next version" value="indefinitely" />
            <v-radio label="For 1 day" value="1_day" />
            <v-radio label="For 1 week" value="1_week" />
            <v-radio label="For 1 month" value="1_month" />
          </v-radio-group>
        </v-card-text>
        <v-card-actions class="justify-end px-4 pb-4">
          <v-btn variant="outlined" @click="dialogSnooze = false">Cancel</v-btn>
          <v-btn color="primary" variant="flat" :loading="snoozeLoading" @click="executeSnooze">Snooze</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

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
import ContainerCompactSummary from "@/components/ContainerCompactSummary.vue";
import ContainerFilter from "@/components/ContainerFilter.vue";
import ContainerDetail from "@/components/ContainerDetail.vue";
import ContainerError from "@/components/ContainerError.vue";
import ContainerImage from "@/components/ContainerImage.vue";
import ContainerTriggers from "@/components/ContainerTriggers.vue";
import ContainerUpdate from "@/components/ContainerUpdate.vue";
import ContainerUpdateDialog from "@/components/ContainerUpdateDialog.vue";
import ContainerBatchUpdateDialog from "@/components/ContainerBatchUpdateDialog.vue";
import IconRenderer from "@/components/IconRenderer.vue";
import {
  deleteContainer,
  getAllContainers,
  snoozeContainer,
  unsnoozeContainer,
} from "@/services/container";
import { getRegistryProviderIcon } from "@/services/registry";
import { getUser } from "@/services/auth";
import { eventService } from "@/services/event";
import { copyToClipboard } from "@/services/clipboard";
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
import ContainerClassificationSummary from "@/components/ContainerClassificationSummary.vue";

export default defineComponent({
  components: {
    ContainerCompactSummary,
    ContainerClassificationSummary,
    ContainerFilter,
    ContainerDetail,
    ContainerError,
    ContainerImage,
    ContainerTriggers,
    ContainerUpdate,
    ContainerUpdateDialog,
    ContainerBatchUpdateDialog,
    IconRenderer,
  },

  setup() {
    const { mainRect } = useLayout();
    return { mainRect };
  },

  data() {
    let itemsPerPage = 10;
    try {
      const saved = localStorage.getItem("itemsPerPage") || localStorage.itemsPerPage;
      if (saved) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed)) {
          itemsPerPage = parsed;
        }
      }
    } catch {
      // ignore
    }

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
      currentUser: null as any,
      itemsPerPage,
      
      drawerOpen: false,
      selectedContainer: null as any,
      drawerTab: "triggers",
      
      deleteEnabled: false,
      dialogDelete: false,
      containerToDelete: null as any,

      dialogSnooze: false,
      containerToSnooze: null as any,
      snoozeDuration: "indefinitely",
      snoozeLoading: false,

      dialogUpdate: false,
      containerToUpdate: null as any,
      animatedRows: new Set<string>(),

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
    itemsPerPage(val: number) {
      try {
        localStorage.setItem("itemsPerPage", String(val));
      } catch {
        // ignore
      }
    },
  },

  created() {
    this._onSseContainerAdded = this.onSseContainerAdded.bind(this);
    this._onSseContainerUpdated = this.onSseContainerUpdated.bind(this);
    this._onSseContainerRemoved = this.onSseContainerRemoved.bind(this);
    this._onSseContainerReport = this.onSseContainerReport.bind(this);
    this._onSseWatchStop = this.onSseWatchStop.bind(this);
    this._onSseVersionEvidenceChanged =
      this.onSseWatchStop.bind(this);
  },

  async mounted() {
    eventService.on("wud:container-added", this._onSseContainerAdded);
    eventService.on("wud:container-updated", this._onSseContainerUpdated);
    eventService.on("wud:container-removed", this._onSseContainerRemoved);
    eventService.on("wud:container-report", this._onSseContainerReport);
    eventService.on("wud:watch-stop", this._onSseWatchStop);
    eventService.on(
      "wud:version-evidence-changed",
      this._onSseVersionEvidenceChanged,
    );
    this.deleteEnabled = (this as any).$serverConfig?.feature?.delete || false;
    try {
      this.currentUser = await getUser();
    } catch {
      // ignore
    }
  },

  unmounted() {
    eventService.off("wud:container-added", this._onSseContainerAdded);
    eventService.off("wud:container-updated", this._onSseContainerUpdated);
    eventService.off("wud:container-removed", this._onSseContainerRemoved);
    eventService.off("wud:container-report", this._onSseContainerReport);
    eventService.off("wud:watch-stop", this._onSseWatchStop);
    eventService.off(
      "wud:version-evidence-changed",
      this._onSseVersionEvidenceChanged,
    );
  },
  computed: {
    canWrite(): boolean {
      if (!this.currentUser) return true;
      return this.currentUser.role === "admin" || this.currentUser.role === "rw";
    },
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
    selectedContainerUpstreamUrl(): string | undefined {
      return this.getSafeExternalUrl(this.selectedContainer?.upstreamUrl);
    },
    selectedContainerChangelogUrl(): string | undefined {
      if (!this.selectedContainer) return undefined;
      const raw = this.selectedContainer.updateAvailable
        ? this.selectedContainer.result?.changelogUrl || this.selectedContainer.changelogUrl
        : this.selectedContainer.changelogUrl;
      return this.getSafeExternalUrl(raw);
    },
    selectedContainerDocUrl(): string | undefined {
      if (!this.selectedContainer) return undefined;
      return this.getSafeExternalUrl(
        this.selectedContainer.documentationUrl || this.selectedContainer.link,
      );
    },
    hasSelectedContainerLinks(): boolean {
      return Boolean(
        this.selectedContainerUpstreamUrl ||
        this.selectedContainerChangelogUrl ||
        this.selectedContainerDocUrl,
      );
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

    getSafeExternalUrl(raw?: string): string | undefined {
      if (!raw || typeof raw !== "string") return undefined;
      const trimmed = raw.trim();
      if (!trimmed) return undefined;
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return undefined;
        }
        return parsed.href;
      } catch {
        return undefined;
      }
    },

    getUpstreamTooltip(url?: string): string {
      const safeUrl = this.getSafeExternalUrl(url);
      if (!safeUrl) return "Source code";
      try {
        const parsed = new URL(safeUrl);
        const path = parsed.pathname.replace(/\/+$/, "");
        const truncatedPath = path.length > 48 ? `${path.slice(0, 47)}…` : path;
        const target = `${parsed.host}${truncatedPath}`;
        return target ? `Source code · ${target}` : "Source code";
      } catch {
        return "Source code";
      }
    },

    openContainerDrawer(container: any) {
      this.selectedContainer = container;
      this.drawerTab = container.result ? "update" : "triggers";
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

    getCompactStatus(container: VersionContainerLike & { updateAvailable?: boolean; isSnoozed?: boolean; isCoolingDown?: boolean }) {
      if (container.updateAvailable) return undefined;
      const { label } = this.getSnoozedVersion(container);
      if (container.isSnoozed || label) {
        return { label: label ? `Snoozed (${label})` : "Snoozed", color: "warning" as const };
      }
      return container.isCoolingDown
        ? { label: "Cooling down", color: "info" as const }
        : { label: "Up to date" };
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
      const copied = await copyToClipboard(value);
      if (copied) {
        (this as any).$eventBus.emit("notify", `${kind} copied to clipboard`);
      } else {
        (this as any).$eventBus.emit(
          "notify",
          `Unable to copy ${kind} to clipboard`,
          "warning"
        );
      }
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
        (this as any).$eventBus.emit("notify", `Error when trying to delete the container (${e.message})`, "error");
      }
      this.containerToDelete = null;
    },

    onSseContainerAdded(container: any) {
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
      this.animatedRows.add(container.id);
      setTimeout(() => {
        this.animatedRows.delete(container.id);
      }, 2000);
    },

    onSseContainerUpdated(container: any) {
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
      this.animatedRows.add(container.id);
      setTimeout(() => {
        this.animatedRows.delete(container.id);
      }, 2000);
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

        if (this.selectedContainer) {
          const refreshed = this.containers.find(
            (container) => container.id === this.selectedContainer.id,
          );

          if (refreshed) {
            this.selectedContainer = refreshed;
          }
        }
      } catch (e: any) {
        (this as any).$eventBus?.emit(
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
      this.snoozeDuration = "indefinitely";
      this.dialogSnooze = true;
    },

    async executeSnooze() {
      if (!this.containerToSnooze) return;
      this.snoozeLoading = true;
      try {
        let until: number | undefined;
        const now = Date.now();
        if (this.snoozeDuration === "1_day") {
          until = now + 24 * 60 * 60 * 1000;
        } else if (this.snoozeDuration === "1_week") {
          until = now + 7 * 24 * 60 * 60 * 1000;
        } else if (this.snoozeDuration === "1_month") {
          until = now + 30 * 24 * 60 * 60 * 1000;
        }

        const targetVersion =
          this.containerToSnooze.updateKind?.remoteValue ||
          this.containerToSnooze.result?.tag ||
          this.containerToSnooze.result?.digest;

        const updated = await snoozeContainer(this.containerToSnooze.id, {
          version: targetVersion,
          until,
        });

        this.containers = this.containers.map((c) =>
          c.id === updated.id ? { ...c, ...updated } : c,
        );
        if (this.selectedContainer && this.selectedContainer.id === updated.id) {
          this.selectedContainer = { ...this.selectedContainer, ...updated };
        }
        (this as any).$eventBus.emit("notify", "Update snoozed successfully");
        this.dialogSnooze = false;
      } catch (e: any) {
        (this as any).$eventBus.emit(
          "notify",
          `Failed to snooze update (${e.message})`,
          "error",
        );
      } finally {
        this.snoozeLoading = false;
        this.containerToSnooze = null;
      }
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
        (this as any).$eventBus.emit("notify", "Update unsnoozed successfully");
      } catch (e: any) {
        (this as any).$eventBus.emit(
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
    
    onRefreshAllContainers(containersRefreshed: any[]) {
      this.containers = containersRefreshed;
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
.compact-detail-drawer :deep(.v-navigation-drawer__content) {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.detail-heading {
  display: flex;
  order: -1;
  align-items: center;
  flex: 1;
  overflow: hidden;
  margin-inline-end: 8px;
}

.detail-actions {
  display: contents;
}

.detail-actions > .v-btn {
  margin-inline-end: 4px;
}

.compact-detail-drawer .detail-toolbar :deep(.v-toolbar__content) {
  display: flow-root;
  height: auto !important;
  min-height: 64px;
  padding-block: 8px;
}

.compact-detail-drawer .detail-actions {
  display: flex;
  float: inline-end;
  margin-inline-start: 6px;
}

.compact-detail-drawer .detail-actions > .v-btn {
  width: 32px;
  height: 32px;
  margin-inline-end: 0;
}

.compact-detail-drawer .detail-heading {
  display: block;
  overflow: visible;
  margin-inline-end: 0;
}

.compact-detail-drawer .detail-icon {
  float: inline-end;
  margin-block: 3px;
  margin-inline-start: 6px;
}

/* Keep the line boxes in the same flow as the floated actions so they can
   use the full width once they clear the buttons. */
.compact-detail-drawer .detail-wording .text-subtitle-1 {
  line-height: 32px;
}

.compact-detail-drawer .detail-wording {
  overflow-wrap: anywhere;
}

/* The slide group's tab buttons stay 36px tall even when its root shrinks. */
.compact-detail-drawer .detail-tabs {
  flex: none;
}

.compact-detail-drawer .detail-shell {
  min-height: 0;
}

.compact-detail-drawer .detail-body {
  flex: 1 1 0;
  min-height: 0;
  max-height: none;
  overflow-wrap: anywhere;
}

.compact-detail-drawer :deep(.detail-body .v-list-item-subtitle),
.compact-detail-drawer :deep(.detail-body .v-list-item-title) {
  display: block;
  white-space: normal;
}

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
  border-radius: 8px;
  margin-block: 6px;
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

.compact-containers :deep(.compact-summary-cell) {
  display: block;
  height: auto !important;
  padding-inline: 12px;
  border: thin solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-radius: 8px;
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

@keyframes row-flash-anim {
  0% { background-color: rgba(var(--v-theme-primary), 0.3); }
  100% { background-color: transparent; }
}

:deep(.v-data-table tbody tr.row-flash) {
  animation: row-flash-anim 2s ease-out;
}
</style>