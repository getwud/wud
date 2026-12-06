<template>
  <button type="button" class="compact-summary text-start py-2" @click.stop="$emit('open')">
    <span class="d-flex align-center font-weight-bold summary-name">
      <IconRenderer :icon="icon || 'mdi:docker'" :size="20" :margin-right="8" aria-hidden="true" />
      <span>{{ name }}</span>
    </span>
    <span class="version-summary d-flex align-center flex-wrap ga-1 mt-1 text-caption">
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
      <span v-else class="text-medium-emphasis">{{ status }}</span>
    </span>
  </button>
  <details class="compact-details text-caption pb-2" @click.stop>
    <summary :aria-label="`Details for ${name}`">Details</summary>
    <dl class="mt-1">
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
    <a v-if="releaseNotes" :href="releaseNotes" target="_blank" rel="noopener noreferrer">
      {{ available ? 'Release notes' : 'Changelog' }}
    </a>
  </details>
</template>

<script setup lang="ts">
import IconRenderer from "@/components/IconRenderer.vue";
import type { FormattedCurrentVersion, FormattedNewVersion } from "@/services/version";

defineProps<{
  name: string;
  icon?: string;
  installed: FormattedCurrentVersion;
  available?: FormattedNewVersion;
  updateColor?: string;
  status: string;
  watcher?: string;
  registry?: string;
  stack?: string;
  upstream?: { name: string; tag: string };
  releaseNotes?: string;
}>();

defineEmits<{ open: [] }>();
</script>

<style scoped>
.compact-summary {
  display: block;
  width: 100%;
  min-height: 44px;
  overflow-wrap: anywhere;
}

.compact-details {
  overflow-wrap: anywhere;
}

.compact-details summary {
  cursor: pointer;
  width: fit-content;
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

.version {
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
