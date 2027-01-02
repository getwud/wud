<template>
  <v-dialog
    :model-value="modelValue"
    @update:model-value="$emit('update:modelValue', $event)"
    max-width="500"
  >
    <v-card class="rounded-lg">
      <v-toolbar color="primary" density="compact" class="px-2">
        <v-icon class="mr-2">{{ isUpstreamTracked ? 'mdi-source-branch' : 'mdi-package-down' }}</v-icon>
        <v-toolbar-title class="text-title-medium font-weight-bold">
          {{ isUpstreamTracked ? 'Rebuild container' : 'Update container' }}
        </v-toolbar-title>
        <v-spacer />
        <v-btn
          icon="mdi-close"
          variant="text"
          size="small"
          :disabled="isUpdating"
          @click="close"
        />
      </v-toolbar>

      <v-card-text class="pa-4">
        <div class="mb-3">
          <div class="text-title-medium font-weight-bold">
            {{ containerDisplayName }}
          </div>
          <div
            v-if="containerImageName"
            class="text-body-small text-medium-emphasis"
          >
            {{ containerImageName }}
          </div>
        </div>

        <div
          class="d-flex align-center justify-center my-3 py-3 px-3 rounded border bg-surface-light"
          style="gap: 16px"
        >
          <div class="text-center">
            <div class="text-body-small text-medium-emphasis mb-1">Current version</div>
            <v-tooltip v-if="currentVersionTooltip" bottom>
              <template v-slot:activator="{ props }">
                <v-chip label size="small" variant="outlined" color="info" v-bind="props">
                  {{ currentVersion }}
                </v-chip>
              </template>
              <span class="text-body-small">{{ currentVersionTooltip }}</span>
            </v-tooltip>
            <v-chip v-else label size="small" variant="outlined" color="info">
              {{ currentVersion }}
            </v-chip>
          </div>
          <v-icon color="primary" size="small">mdi-arrow-right</v-icon>
          <div class="text-center">
            <div class="text-body-small text-medium-emphasis mb-1">Available version</div>
            <v-tooltip v-if="newVersionTooltip" bottom>
              <template v-slot:activator="{ props }">
                <v-chip label size="small" variant="flat" color="primary" v-bind="props">
                  {{ displayNewVersion }}
                </v-chip>
              </template>
              <span class="text-body-small">{{ newVersionTooltip }}</span>
            </v-tooltip>
            <v-chip v-else label size="small" variant="flat" color="primary">
              {{ displayNewVersion }}
            </v-chip>
          </div>
        </div>

        <v-alert
          v-if="isUpstreamTracked"
          type="info"
          variant="tonal"
          density="compact"
          icon="mdi-source-branch"
          class="mb-3 text-body-small"
        >
          This container runs a locally built image that tracks the upstream image
          <strong>{{ upstreamRef }}</strong>. It cannot be updated by pulling: rebuild it
          from <strong>{{ upstreamTarget }}</strong>. Pull-based triggers (docker,
          dockercompose, nomad) are not offered here.
        </v-alert>

        <v-alert
          v-if="container.isCoolingDown"
          type="info"
          variant="tonal"
          density="compact"
          icon="mdi-timer-sand"
          class="mb-3 text-body-small"
        >
          This container is currently in cool-down. Updating now will override the cooldown period and install the update immediately.
        </v-alert>

        <UpdateTriggerSelector
          v-model="selectedTriggerKey"
          :triggers="triggers"
          :loading="loadingTriggers"
          :disabled="isUpdating"
          :empty-message="emptyTriggerMessage"
        />
      </v-card-text>

      <v-divider />

      <v-card-actions class="pa-3 justify-end bg-surface">
        <v-btn
          variant="outlined"
          size="small"
          :disabled="isUpdating"
          @click="close"
        >
          Cancel
        </v-btn>
        <v-btn
          variant="flat"
          color="primary"
          size="small"
          :loading="isUpdating"
          :disabled="!selectedTrigger || isUpdating || triggers.length === 0"
          :prepend-icon="container.isCoolingDown ? 'mdi-lightning-bolt' : isUpstreamTracked ? 'mdi-source-branch' : 'mdi-package-down'"
          @click="confirmUpdate"
        >
          {{ container.isCoolingDown ? (isUpstreamTracked ? 'Rebuild now' : 'Update now') : isUpstreamTracked ? 'Rebuild' : 'Update' }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script lang="ts">
import { defineComponent, inject, PropType } from "vue";
import { getContainerTriggers, runTrigger } from "@/services/container";
import UpdateTriggerSelector from "@/components/UpdateTriggerSelector.vue";
import {
  formatDialogCurrentVersion,
  formatNewVersion,
  FormattedDialogCurrentVersion,
  FormattedNewVersion,
  VersionFilters,
} from "@/services/version";

// Kept in sync with UPDATE_TRIGGER_TYPES in app/triggers/associatedTriggers.ts,
// which the Home Assistant MQTT install handler also uses so both surfaces
// agree on what counts as an "update trigger" for a container.
export const UPDATER_TRIGGER_TYPES = ["docker", "dockercompose", "command", "nomad"];

// Triggers that update by pulling the image and recreating the container.
// They refuse containers tracking an upstream image (locally built derivative),
// so the dialog does not offer them for such containers.
export const PULL_BASED_TRIGGER_TYPES = ["docker", "dockercompose", "nomad"];

interface TriggerConfig {
  threshold?: string;
  includebydefault?: boolean;
  [key: string]: unknown;
}

interface ContainerTriggerItem {
  id?: string;
  type: string;
  name: string;
  configuration?: TriggerConfig;
}

interface ContainerUpdateDialogProps {
  id?: string;
  name?: string;
  displayName?: string;
  watcher?: string;
  image?: {
    name?: string;
    path?: string;
    registry?: { name?: string };
    tag?: { value?: string };
    version?: string;
    created?: string;
    upstream?: {
      ref?: string;
      source?: string;
      name?: string;
      registry?: { name?: string };
      tag?: string;
    };
  };
  updateKind?: {
    kind?: string;
    localValue?: string;
    remoteValue?: string;
    semverDiff?: string;
  };
  result?: {
    created?: string;
    tag?: string;
    version?: string;
    digest?: string;
  };
  isCoolingDown?: boolean;
  coolingDownUntil?: number;
}

export default defineComponent({
  name: "ContainerUpdateDialog",
  components: { UpdateTriggerSelector },
  props: {
    modelValue: {
      type: Boolean,
      default: false,
    },
    container: {
      type: Object as PropType<ContainerUpdateDialogProps>,
      required: true,
    },
    newVersion: {
      type: String,
      default: "",
    },
  },
  emits: ["update:modelValue", "updated"],
  setup() {
    const eventBus = inject("eventBus", null) as {
      emit: (event: string, ...args: unknown[]) => void;
    } | null;
    return { eventBus };
  },
  data() {
    return {
      triggers: [] as ContainerTriggerItem[],
      selectedTriggerKey: null as string | null,
      loadingTriggers: false,
      isUpdating: false,
    };
  },
  computed: {
    containerDisplayName(): string {
      return this.container?.displayName || this.container?.name || "Unknown container";
    },
    containerImageName(): string {
      return this.container?.image?.name || this.container?.image?.path || "";
    },
    isUpstreamTracked(): boolean {
      return Boolean(this.container?.image?.upstream);
    },
    upstreamRef(): string {
      const upstream = this.container?.image?.upstream;
      return upstream?.ref || upstream?.name || "";
    },
    filters(): VersionFilters {
      return (this as unknown as { $filters?: VersionFilters }).$filters || {};
    },
    dialogCurrentVersion(): FormattedDialogCurrentVersion {
      return formatDialogCurrentVersion(this.container, this.filters);
    },
    formattedNewVersion(): FormattedNewVersion {
      return formatNewVersion(this.container, 15, this.filters);
    },
    upstreamTarget(): string {
      const upstream = this.container?.image?.upstream;
      if (!upstream) return "";
      const name = upstream.name || upstream.ref || "";
      const tag =
        this.container?.result?.tag ||
        (this.container?.updateKind?.kind !== "digest"
          ? this.container?.updateKind?.remoteValue
          : undefined) ||
        upstream.tag ||
        this.container?.image?.tag?.value ||
        "";
      return tag ? `${name}:${tag}` : name;
    },
    currentVersion(): string {
      return this.dialogCurrentVersion.label;
    },
    currentVersionTooltip(): string | undefined {
      return this.dialogCurrentVersion.tooltip;
    },
    displayNewVersion(): string {
      if (this.newVersion) {
        return this.newVersion;
      }
      if (!this.container) return "unknown";
      return this.formattedNewVersion.inlineLabel;
    },
    newVersionTooltip(): string | undefined {
      if (this.newVersion) {
        return undefined;
      }
      return this.formattedNewVersion.tooltip;
    },
    emptyTriggerMessage(): string {
      if (this.isUpstreamTracked) {
        return `No command trigger is configured for this container. Rebuild the image from ${this.upstreamTarget} yourself, or configure a command trigger that runs your build.`;
      }
      return "No update trigger (docker, dockercompose, command, nomad) is configured for this container.";
    },
    singleTriggerLabel(): string {
      if (this.triggers.length !== 1) return "";
      const t = this.triggers[0];
      return `${t.type} (${t.name})`;
    },
    selectedTrigger(): ContainerTriggerItem | undefined {
      if (!this.selectedTriggerKey) return undefined;
      return (this.triggers || []).find(
        (t) => `${t.type}.${t.name}` === this.selectedTriggerKey,
      );
    },
  },
  watch: {
    async modelValue(val: boolean) {
      if (val) {
        await this.loadTriggers();
      }
    },
    container: {
      async handler(newVal: ContainerUpdateDialogProps | undefined) {
        if (this.modelValue && newVal?.id) {
          await this.loadTriggers();
        }
      },
      deep: true,
    },
  },
  async mounted() {
    if (this.modelValue && this.container?.id) {
      await this.loadTriggers();
    }
  },
  methods: {
    selectDefaultTrigger() {
      if (!this.triggers || this.triggers.length === 0) {
        this.selectedTriggerKey = null;
        return;
      }
      const preferredTrigger = this.triggers.find(
        (t) => t.type === "docker" || t.type === "dockercompose",
      );
      if (preferredTrigger) {
        this.selectedTriggerKey = `${preferredTrigger.type}.${preferredTrigger.name}`;
      } else {
        this.selectedTriggerKey = `${this.triggers[0].type}.${this.triggers[0].name}`;
      }
    },
    async loadTriggers() {
      if (!this.container?.id) return;
      this.loadingTriggers = true;
      try {
        const rawTriggers = (await getContainerTriggers(this.container.id)) || [];
        this.triggers = rawTriggers.filter(
          (t: ContainerTriggerItem) =>
            UPDATER_TRIGGER_TYPES.includes(t.type) &&
            (!this.isUpstreamTracked || !PULL_BASED_TRIGGER_TYPES.includes(t.type)),
        );
        this.selectDefaultTrigger();
      } catch {
        this.triggers = [];
        this.selectedTriggerKey = null;
      } finally {
        this.loadingTriggers = false;
      }
    },
    close() {
      this.$emit("update:modelValue", false);
    },
    async confirmUpdate() {
      if (!this.selectedTrigger || !this.container?.id) return;
      this.isUpdating = true;
      try {
        await runTrigger({
          containerId: this.container.id,
          triggerType: this.selectedTrigger.type,
          triggerName: this.selectedTrigger.name,
          ...(this.container.isCoolingDown ? { overrideCooldown: true } : {}),
        });
        const bus = this.eventBus || this.$eventBus;
        bus?.emit(
          "notify",
          `Update triggered successfully for ${this.containerDisplayName}`,
        );
        this.$emit("updated", this.selectedTrigger);
        this.close();
      } catch (err: unknown) {
        const bus = this.eventBus || this.$eventBus;
        const errorMessage = err instanceof Error ? err.message : String(err);
        bus?.emit(
          "notify",
          `Update triggered with error (${errorMessage})`,
          "error",
        );
      } finally {
        this.isUpdating = false;
      }
    },
  },
});
</script>
