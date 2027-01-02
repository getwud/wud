<template>
  <v-navigation-drawer
    :model-value="modelValue"
    @update:model-value="$emit('update:modelValue', $event)"
    location="right"
    temporary
    :width="width"
    :class="{ 'compact-detail-drawer': compact }"
    class="border-s"
    elevation="5"
  >
    <template v-if="container">
      <div class="detail-shell d-flex flex-column h-100">
        <!-- Drawer Header -->
        <v-toolbar flat color="surface" class="detail-toolbar border-b px-2 flex-shrink-0">
          <div class="detail-actions">
            <v-btn
              v-if="(container.updateAvailable || container.isCoolingDown) && canWrite"
              :icon="container.image?.upstream ? 'mdi-source-branch' : 'mdi-package-down'"
              :color="container.isCoolingDown ? 'warning' : 'primary'"
              variant="text"
              size="small"
              @click="$emit('update', container)"
              :title="container.isCoolingDown ? (container.image?.upstream ? 'Override cooldown and rebuild' : 'Override cooldown and update') : container.image?.upstream ? 'Rebuild from the new upstream version' : 'Update container'"
            ></v-btn>
            <v-btn
              v-if="container.updateAvailable && canWrite"
              icon="mdi-bell-sleep"
              color="warning"
              variant="text"
              size="small"
              @click="$emit('snooze', container)"
              title="Snooze update"
            ></v-btn>
            <v-btn
              v-if="(container.isSnoozed || container.snoozedVersion) && canWrite"
              icon="mdi-bell-ring"
              color="primary"
              variant="text"
              size="small"
              @click="$emit('unsnooze', container)"
              title="Unsnooze update"
            ></v-btn>
            <v-btn
              v-if="deleteEnabled && canWrite"
              icon="mdi-delete"
              color="error"
              variant="text"
              size="small"
              @click="$emit('delete', container)"
              title="Delete container"
            ></v-btn>
            <v-btn
              icon="mdi-close"
              variant="text"
              size="small"
              @click="$emit('update:modelValue', false)"
              title="Close details"
            ></v-btn>
          </div>
          <div class="detail-heading">
            <IconRenderer
              :icon="container.displayIcon || 'mdi:docker'"
              :size="26"
              class="detail-icon flex-shrink-0"
              :class="{ 'mr-3': !compact }"
            />
            <div class="detail-wording" :class="{ 'text-truncate': !compact }">
              <div class="text-title-medium font-weight-bold" :class="{ 'text-truncate': !compact }">
                {{ container.displayName || container.name }}
              </div>
              <div class="text-body-small text-medium-emphasis" :class="{ 'text-truncate': !compact }">
                {{ container.image?.registry?.name }} &bull; {{ container.watcher }}
                <template v-if="container.stack">
                  &bull; <v-icon size="x-small" class="mr-0.5">mdi-layers-outline</v-icon>{{ container.stack }}
                </template>
              </div>
            </div>
          </div>
        </v-toolbar>

        <!-- Contextual Quick-Links Strip -->
        <div
          v-if="hasLinks"
          class="px-4 py-2 bg-surface border-b d-flex align-center flex-wrap ga-2 flex-shrink-0"
          data-testid="drawer-quick-links"
        >
          <v-tooltip v-if="upstreamUrl" location="bottom">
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
                :href="upstreamUrl"
                target="_blank"
                rel="noopener noreferrer"
                v-bind="props"
              >
                Source
              </v-btn>
            </template>
            <span>{{ getUpstreamTooltip(upstreamUrl) }}</span>
          </v-tooltip>
          <v-btn
            v-if="changelogUrl"
            variant="tonal"
            color="secondary"
            size="small"
            density="comfortable"
            prepend-icon="mdi-history"
            append-icon="mdi-open-in-new"
            class="text-none font-weight-medium"
            data-testid="drawer-changelog-link"
            :href="changelogUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            {{ container.updateAvailable ? 'Release notes' : 'Changelog' }}
          </v-btn>
          <v-btn
            v-if="docUrl"
            variant="tonal"
            color="secondary"
            size="small"
            density="comfortable"
            prepend-icon="mdi-book-open-page-variant"
            append-icon="mdi-open-in-new"
            class="text-none font-weight-medium"
            data-testid="drawer-docs-link"
            :href="docUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            Docs
          </v-btn>
        </div>

        <!-- Drawer Content Tabs -->
        <v-tabs
          :model-value="tab"
          @update:model-value="$emit('update:tab', $event)"
          color="primary"
          align-tabs="start"
          density="compact"
          class="detail-tabs border-b px-2 bg-surface flex-shrink-0"
        >
          <v-tab value="update" v-if="container.result">
            <v-icon start size="small">mdi-package-down</v-icon> Update
          </v-tab>
          <v-tab value="triggers">
            <v-icon start size="small">mdi-bell-ring</v-icon> Triggers
          </v-tab>
          <v-tab value="image">
            <v-icon start size="small">mdi-package-variant-closed</v-icon> Image
          </v-tab>
          <v-tab value="container">
            <IconRenderer :icon="container.displayIcon || 'mdi:docker'" :size="16" :margin-right="4" /> Container
          </v-tab>
          <v-tab value="error" v-if="container.error">
            <v-icon start size="small" color="error">mdi-alert</v-icon> Error
          </v-tab>
        </v-tabs>

        <!-- Drawer Tab Windows -->
        <div class="detail-body pa-4 flex-grow-1 overflow-y-auto">
          <v-window
            :model-value="tab"
            @update:model-value="$emit('update:tab', $event)"
          >
            <v-window-item value="update" v-if="container.result">
              <container-update
                :result="container.result"
                :semver="container.image?.tag?.semver"
                :update-kind="container.updateKind"
                :update-available="container.updateAvailable"
                :is-cooling-down="container.isCoolingDown"
                :cooling-down-until="container.coolingDownUntil"
                :is-snoozed="container.isSnoozed"
                :snoozed-version="container.snoozedVersion"
                :snoozed-until="container.snoozedUntil"
                :upstream="container.image?.upstream"
                :can-write="canWrite"
                @override-cooldown="$emit('update', container)"
              />
            </v-window-item>
            <v-window-item value="triggers">
              <container-triggers
                :key="container.id"
                :container="container"
              />
            </v-window-item>
            <v-window-item value="image">
              <container-image :image="container.image" />
            </v-window-item>
            <v-window-item value="container">
              <container-detail :container="container" />
            </v-window-item>
            <v-window-item value="error" v-if="container.error">
              <container-error :error="container.error" />
            </v-window-item>
          </v-window>
        </div>
      </div>
    </template>
  </v-navigation-drawer>
</template>

<script lang="ts">
import { defineComponent, PropType } from "vue";
import ContainerDetail from "@/components/ContainerDetail.vue";
import ContainerError from "@/components/ContainerError.vue";
import ContainerImage from "@/components/ContainerImage.vue";
import ContainerTriggers from "@/components/ContainerTriggers.vue";
import ContainerUpdate from "@/components/ContainerUpdate.vue";
import IconRenderer from "@/components/IconRenderer.vue";
import { getSafeExternalUrl, getUpstreamTooltip } from "@/services/url";

export interface ContainerDetailDrawerItem {
  id: string;
  name?: string;
  displayName?: string;
  displayIcon?: string;
  watcher?: string;
  stack?: string;
  upstreamUrl?: string;
  changelogUrl?: string;
  documentationUrl?: string;
  link?: string;
  updateAvailable?: boolean;
  isCoolingDown?: boolean;
  coolingDownUntil?: number;
  isSnoozed?: boolean;
  snoozedVersion?: string;
  snoozedUntil?: number;
  updateKind?: Record<string, unknown>;
  result?: {
    changelogUrl?: string;
    [key: string]: unknown;
  };
  image?: {
    registry?: {
      name?: string;
    };
    tag?: {
      semver?: boolean;
    };
    upstream?: Record<string, unknown>;
    [key: string]: unknown;
  };
  error?: {
    message: string;
  };
  [key: string]: unknown;
}

export default defineComponent({
  name: "ContainerDetailDrawer",

  components: {
    ContainerDetail,
    ContainerError,
    ContainerImage,
    ContainerTriggers,
    ContainerUpdate,
    IconRenderer,
  },

  props: {
    modelValue: {
      type: Boolean,
      default: false,
    },
    container: {
      type: Object as PropType<ContainerDetailDrawerItem | null>,
      default: null,
    },
    tab: {
      type: String,
      default: "triggers",
    },
    compact: {
      type: Boolean,
      default: false,
    },
    width: {
      type: Number,
      default: 640,
    },
    canWrite: {
      type: Boolean,
      default: false,
    },
    deleteEnabled: {
      type: Boolean,
      default: false,
    },
  },

  emits: [
    "update:modelValue",
    "update:tab",
    "update",
    "snooze",
    "unsnooze",
    "delete",
  ],

  computed: {
    upstreamUrl(): string | undefined {
      return getSafeExternalUrl(this.container?.upstreamUrl);
    },
    changelogUrl(): string | undefined {
      if (!this.container) return undefined;
      const raw = this.container.updateAvailable
        ? this.container.result?.changelogUrl || this.container.changelogUrl
        : this.container.changelogUrl;
      return getSafeExternalUrl(raw);
    },
    docUrl(): string | undefined {
      if (!this.container) return undefined;
      return getSafeExternalUrl(
        this.container.documentationUrl || this.container.link,
      );
    },
    hasLinks(): boolean {
      return Boolean(this.upstreamUrl || this.changelogUrl || this.docUrl);
    },
  },

  methods: {
    getUpstreamTooltip,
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
.compact-detail-drawer .detail-wording .text-title-medium {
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
</style>
