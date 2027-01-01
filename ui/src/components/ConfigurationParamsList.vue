<template>
  <v-list density="compact" v-if="items.length > 0" class="py-0">
    <template v-for="(cfg, index) in items" :key="cfg.key">
      <v-list-item class="py-2 px-3">
        <div class="d-flex align-center justify-space-between mb-1">
          <span class="text-body-small font-weight-bold text-capitalize text-medium-emphasis">
            {{ cfg.key }}
          </span>
          <v-btn
            icon="mdi-content-copy"
            variant="text"
            size="x-small"
            density="compact"
            class="text-medium-emphasis hover-opacity-100"
            @click.stop="$emit('copy', cfg.key, cfg.value)"
            title="Copy value"
          ></v-btn>
        </div>
        <div>
          <!-- Boolean Value -->
          <template v-if="typeof cfg.value === 'boolean'">
            <v-chip
              size="x-small"
              :color="cfg.value ? 'success' : undefined"
              variant="tonal"
              label
              class="font-weight-medium"
            >
              {{ cfg.value ? 'true' : 'false' }}
            </v-chip>
          </template>
          <!-- Empty / Null Value or Empty Object -->
          <template v-else-if="isEmptyValue(cfg.value)">
            <span class="text-body-small text-medium-emphasis font-italic">&lt;empty&gt;</span>
          </template>
          <!-- Complex Object or Array -->
          <template v-else-if="typeof cfg.value === 'object'">
            <pre class="bg-surface-light border pa-2 rounded text-body-small overflow-x-auto my-1">{{ JSON.stringify(cfg.value, null, 2) }}</pre>
          </template>
          <!-- Standard string / number -->
          <template v-else>
            <span class="text-body-medium font-weight-medium text-high-emphasis word-break-all">
              {{ cfg.value }}
            </span>
          </template>
        </div>
      </v-list-item>
      <v-divider v-if="index < items.length - 1" />
    </template>
  </v-list>

  <div v-else class="pa-6 text-center text-medium-emphasis">
    <v-icon size="36" class="mb-2 opacity-50">{{ emptyIcon }}</v-icon>
    <div class="text-body-medium">{{ emptyTitle }}</div>
    <div v-if="emptySubtitle" class="text-body-small text-medium-emphasis">
      {{ emptySubtitle }}
    </div>
  </div>
</template>

<script lang="ts">
import type { ConfigurationParam } from "@/utils/configuration";
import { defineComponent, type PropType } from "vue";

export default defineComponent({
  name: "ConfigurationParamsList",
  props: {
    items: {
      type: Array as PropType<ConfigurationParam[]>,
      required: true,
    },
    emptyIcon: {
      type: String,
      default: "mdi-tune-variant",
    },
    emptyTitle: {
      type: String,
      default: "Default configuration",
    },
    emptySubtitle: {
      type: String,
      default: "No custom parameters set",
    },
  },
  emits: ["copy"],
  methods: {
    isEmptyValue(value: unknown): boolean {
      return (
        value === undefined ||
        value === null ||
        value === "" ||
        (typeof value === "object" && Object.keys(value).length === 0)
      );
    },
  },
});
</script>

<style scoped>
.word-break-all {
  word-break: break-word;
}
.hover-opacity-100:hover {
  opacity: 1 !important;
}
</style>
