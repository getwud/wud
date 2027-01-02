<template>
  <button type="button" class="compact-summary text-start pt-1 pb-0" @click.stop="$emit('open')">
    <span class="d-flex align-center font-weight-bold summary-name">
      <IconRenderer :icon="icon || 'mdi:docker'" :size="20" :margin-right="8" aria-hidden="true" />
      <span>{{ name }}</span>
    </span>
    <span class="version-summary d-flex align-center flex-wrap ga-1 mt-1 text-body-small">
      <v-chip label variant="tonal" size="small" class="version font-weight-medium">
        <span class="version-label">
          <span class="d-sr-only">Installed: </span>{{ installed.primary || installed.inlineLabel }}<template v-if="installed.primary && installed.secondary">{{ ' ' }}<span class="version-annotation">({{ installed.secondary }})</span></template>
        </span>
      </v-chip>
      <template v-if="available">
        <span class="d-inline-flex align-center ga-1 version-transition">
          <span class="version-arrow" aria-hidden="true">→</span>
          <v-chip label variant="flat" size="small" :color="updateColor" class="version font-weight-bold">
            <span class="version-label">
              <span class="d-sr-only">Available: </span>{{ available.primary }}<template v-if="available.secondary">{{ ' ' }}<span class="version-annotation">({{ available.secondary }})</span></template>
            </span>
          </v-chip>
        </span>
      </template>
      <v-chip v-else-if="status?.color" label variant="tonal" size="small" :color="status.color" class="version">
        <span class="version-label">{{ status.label }}</span>
      </v-chip>
      <span v-else-if="status" class="text-medium-emphasis">{{ status.label }}</span>
      <v-chip v-if="checkFailed" label variant="tonal" size="small" color="error" prepend-icon="mdi-alert">
        Check failed
      </v-chip>
    </span>
  </button>
  <details v-if="hasDetails" class="compact-details text-body-small" @click.stop>
    <summary :aria-label="`Details for ${name}`">Details</summary>
    <dl v-if="hasMetadata" class="mt-1">
      <template v-if="watcher">
        <dt>Watcher</dt><dd>{{ watcher }}</dd>
      </template>
      <template v-if="registry">
        <dt>Registry</dt><dd>{{ registry }}</dd>
      </template>
      <template v-if="stack">
        <dt>Stack</dt><dd>{{ stack }}</dd>
      </template>
      <template v-if="upstream">
        <dt>Upstream</dt><dd>{{ upstream.name }}:{{ upstream.tag }} · Updates require a rebuild</dd>
      </template>
      <template v-if="available?.isRebuild">
        <dt>Update type</dt><dd>Same version rebuilt</dd>
      </template>
      <template v-if="available?.fullDigest">
        <dt>New digest</dt><dd>{{ available.fullDigest }}</dd>
      </template>
    </dl>
    <a v-if="safeReleaseNotes" class="text-primary d-inline-flex align-center ga-1 mt-2 py-1" :href="safeReleaseNotes" target="_blank" rel="noopener noreferrer">
      {{ available ? 'Release notes' : 'Changelog' }}
    </a>
  </details>
</template>

<script setup lang="ts">
import { computed } from "vue";
import IconRenderer from "@/components/IconRenderer.vue";
import type { FormattedCurrentVersion, FormattedNewVersion } from "@/services/version";
import { getSafeExternalUrl } from "@/services/url";

const props = defineProps<{
  name: string;
  icon?: string;
  installed: FormattedCurrentVersion;
  available?: FormattedNewVersion;
  updateColor?: string;
  status?: { label: string; color?: "warning" | "info" };
  checkFailed?: boolean;
  watcher?: string;
  registry?: string;
  stack?: string;
  upstream?: { name?: string; tag?: string };
  releaseNotes?: string;
}>();

const safeReleaseNotes = computed(() => getSafeExternalUrl(props.releaseNotes));
const hasMetadata = computed(() => Boolean(
  props.watcher || props.registry || props.stack || props.upstream ||
  props.available?.isRebuild || props.available?.fullDigest
));
const hasDetails = computed(() => hasMetadata.value || Boolean(safeReleaseNotes.value));

defineEmits<{ open: [] }>();
</script>

<style scoped>
.compact-summary {
  display: block;
  appearance: none;
  background: none;
  border: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
  padding-inline: 0;
  width: 100%;
  min-height: 44px;
  overflow-wrap: anywhere;
}

.compact-details {
  overflow-wrap: anywhere;
}

.compact-details[open] {
  padding-bottom: 8px;
}

.compact-details summary {
  cursor: pointer;
  width: fit-content;
  box-sizing: border-box;
  min-height: 40px;
  padding-block: 10px;
}

.compact-summary:focus-visible,
.compact-details summary:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
  border-radius: 4px;
}

.compact-details dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  column-gap: 8px;
}

.compact-details dt {
  font-weight: 600;
}

.summary-name {
  min-height: 28px;
  line-height: 1.25;
}

.compact-summary :deep(.icon-renderer) {
  flex-shrink: 0;
}

/* Wrap the pair before shrinking a tag, based on the space the card actually has. */
.version-summary > .version,
.version-transition {
  flex: none;
  width: max-content;
  max-width: 100%;
}

.version-arrow {
  align-self: flex-start;
  margin-block-start: 4px;
}

.version-transition .version {
  min-width: 0;
}

.v-chip.version {
  font-variant-numeric: tabular-nums;
  height: auto;
  min-height: 24px;
  max-width: 100%;
  white-space: normal;
  padding-block: 2px;
}

.version :deep(.v-chip__content) {
  min-width: 0;
}

.version-label {
  min-width: 0;
  overflow-wrap: anywhere;
}

/* Keep supplemental version text together if it fits on a fresh line. */
.version-annotation {
  display: inline-block;
  max-width: 100%;
}
</style>
