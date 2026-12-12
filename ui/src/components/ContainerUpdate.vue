<template>
  <div>
    <v-alert
      v-if="isCoolingDown"
      color="info"
      variant="tonal"
      density="compact"
      icon="mdi-timer-sand"
      class="mb-3"
    >
      <div class="d-flex align-center justify-space-between flex-wrap" style="gap: 8px">
        <div>
          <div class="font-weight-medium">Update in cool-down</div>
          <div class="text-caption">
            A new version is available but currently held in cool-down period{{ coolingDownUntil ? ` until ${new Date(coolingDownUntil).toLocaleString()}` : '' }}.
          </div>
        </div>
        <v-btn
          v-if="canWrite"
          color="primary"
          variant="flat"
          size="small"
          prepend-icon="mdi-lightning-bolt"
          @click="$emit('override-cooldown')"
        >
          {{ upstream ? 'Rebuild now' : 'Update now' }}
        </v-btn>
      </div>
    </v-alert>

    <v-alert
      v-if="upstream && (updateAvailable || isCoolingDown)"
      color="info"
      variant="tonal"
      density="compact"
      icon="mdi-source-branch"
      class="mb-3"
    >
      <div class="font-weight-medium">Rebuild required</div>
      <div class="text-caption">
        This container runs a locally built image tracking upstream
        {{ upstream.name }}:{{ upstream.tag }}. Rebuild it from
        {{ upstream.name }}:{{ result?.tag }} to apply the update; pulling the upstream image
        would drop the local build.
      </div>
    </v-alert>

    <v-alert
      v-if="isSnoozed || snoozedVersion"
      color="warning"
      variant="tonal"
      density="compact"
      icon="mdi-bell-sleep"
      class="mb-3"
    >
      <div class="font-weight-medium">Update snoozed</div>
      <div class="text-caption">
        Version {{ snoozedVersion }} is snoozed{{ snoozedUntil ? ` until ${new Date(snoozedUntil).toLocaleString()}` : ' indefinitely' }}.
      </div>
    </v-alert>

    <v-list density="compact" v-if="updateAvailable || isCoolingDown || isSnoozed || snoozedVersion">
      <v-list-item v-if="result.tag">
        <template v-slot:prepend>
          <v-icon color="secondary">mdi-tag</v-icon>
        </template>
        <v-list-item-title>
          Tag
          <v-chip v-if="semver" size="x-small" variant="outlined" color="success" label
            >semver</v-chip
          >
        </v-list-item-title>
        <v-list-item-subtitle>
          {{ result.tag }}
          <v-tooltip bottom>
            <template v-slot:activator="{ props }">
              <v-btn
                variant="text"
                size="small"
                icon
                v-bind="props"
                @click="copyToClipboard('update tag', result.tag)"
              >
                <v-icon size="small">mdi-clipboard</v-icon>
              </v-btn>
            </template>
            <span class="text-caption">Copy to clipboard</span>
          </v-tooltip>
        </v-list-item-subtitle>
      </v-list-item>
      <v-list-item v-if="versionDetails">
        <template v-slot:prepend>
          <v-icon color="secondary">mdi-check-decagram</v-icon>
        </template>
        <v-list-item-title>{{ versionDetails.title }}</v-list-item-title>
        <v-list-item-subtitle>{{ versionDetails.label }}</v-list-item-subtitle>
        <v-list-item-subtitle v-if="versionDetails.releaseTag">
          Release: {{ versionDetails.releaseTag }}
        </v-list-item-subtitle>
        <v-list-item-subtitle
          v-if="versionDetails.revision"
          :title="versionDetails.revision"
        >
          Commit: {{ versionDetails.revision.slice(0, 12) }}
        </v-list-item-subtitle>
        <v-list-item-subtitle v-if="versionDetails.created">
          Built: {{ $filters.dateTime(versionDetails.created) }}
        </v-list-item-subtitle>
      </v-list-item>
      <v-list-item v-if="result.version">
        <template v-slot:prepend>
          <v-icon color="secondary">mdi-package-variant</v-icon>
        </template>
        <v-list-item-title>Version (publisher metadata)</v-list-item-title>
        <v-list-item-subtitle>
          {{ result.version }}
        </v-list-item-subtitle>
      </v-list-item>
      <v-list-item v-if="result.created">
        <template v-slot:prepend>
          <v-icon color="secondary">mdi-calendar-clock</v-icon>
        </template>
        <v-list-item-title>Built</v-list-item-title>
        <v-list-item-subtitle>
          {{ $filters.dateTime(result.created) }}
        </v-list-item-subtitle>
      </v-list-item>
      <v-list-item v-if="result.link">
        <template v-slot:prepend>
          <v-icon color="secondary">mdi-link</v-icon>
        </template>
        <v-list-item-title>Link</v-list-item-title>
        <v-list-item-subtitle
          ><a :href="result.link" target="_blank">{{ result.link }}</a>
        </v-list-item-subtitle>
      </v-list-item>
      <v-list-item v-if="result.digest">
        <template v-slot:prepend>
          <v-icon color="secondary">mdi-function-variant</v-icon>
        </template>
        <v-list-item-title> Digest </v-list-item-title>
        <v-list-item-subtitle>
          {{ result.digest }}
          <v-tooltip bottom>
            <template v-slot:activator="{ props }">
              <v-btn
                variant="text"
                size="small"
                icon
                v-bind="props"
                @click="copyToClipboard('update digest', result.digest)"
              >
                <v-icon size="small">mdi-clipboard</v-icon>
              </v-btn>
            </template>
            <span class="text-caption">Copy to clipboard</span>
          </v-tooltip>
        </v-list-item-subtitle>
      </v-list-item>
      <v-list-item v-if="updateKind && updateKind.kind && updateKind.kind !== 'unknown'">
        <template v-slot:prepend>
          <v-icon v-if="updateKind.semverDiff === 'patch'" color="success"
            >mdi-information</v-icon
          >
          <v-icon v-else-if="updateKind.semverDiff === 'major'" color="error"
            >mdi-alert-decagram</v-icon
          >
          <v-icon
            v-else-if="updateKind.semverDiff === 'rebuild' || updateKind.semverDiff === 'same'"
            color="info"
            >mdi-refresh</v-icon
          >
          <v-icon v-else color="warning">mdi-alert</v-icon>
        </template>
        <v-list-item-title>Update kind</v-list-item-title>
        <v-list-item-subtitle>
          {{ updateKindFormatted }}
        </v-list-item-subtitle>
      </v-list-item>
    </v-list>
    <v-card-text v-else>No update available</v-card-text>
    <ContainerClassification
      v-if="updateAvailable && !isSnoozed && !upstream"
      :container="versionContainer"
    />
  </div>
</template>

<script lang="ts">
import { resolvedVersionDetails } from "@/services/versionEvidence";
import { defineComponent } from "vue";
import ContainerClassification from "@/components/ContainerClassification.vue";
import { copyToClipboard } from "@/services/clipboard";

export default defineComponent({
  components: { ContainerClassification },
  emits: ["override-cooldown"],
  props: {
    versionContainer: {
      type: Object,
      default: null,
    },
    canWrite: {
      type: Boolean,
      default: true,
    },
    semver: {
      type: Boolean,
    },
    result: {
      type: Object,
    },
    updateKind: {
      type: Object,
    },
    updateAvailable: {
      type: Boolean,
    },
    isCoolingDown: {
      type: Boolean,
      default: false,
    },
    coolingDownUntil: {
      type: Number,
      default: null,
    },
    isSnoozed: {
      type: Boolean,
      default: false,
    },
    snoozedVersion: {
      type: String,
      default: "",
    },
    snoozedUntil: {
      type: Number,
      default: null,
    },
    // Upstream image tracked by a locally built container (image.upstream)
    upstream: {
      type: Object,
      default: null,
    },
  },
  computed: {
    versionDetails() {
      return resolvedVersionDetails(
        this.versionContainer,
        "available",
      );
    },
    updateKindFormatted() {
      let kind = "Unknown";
      if (this.updateKind) {
        kind = this.updateKind.kind;
      }
      if (this.updateKind?.semverDiff) {
        kind = this.updateKind.semverDiff;
      }
      return kind;
    },
  },
  methods: {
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
  },
});
</script>
