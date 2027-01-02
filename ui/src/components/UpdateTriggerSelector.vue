<template>
  <div v-if="loading" class="text-center py-4">
    <v-progress-circular
      indeterminate
      color="primary"
      size="24"
      class="mr-2"
    />
    <span class="text-body-small text-medium-emphasis">{{ loadingText }}</span>
  </div>

  <v-alert
    v-else-if="triggers.length === 0"
    type="warning"
    variant="tonal"
    density="compact"
    class="mt-3 text-body-small"
  >
    <slot name="empty">{{ emptyMessage }}</slot>
  </v-alert>

  <div
    v-else-if="triggers.length === 1"
    class="mt-3 py-2 px-3 rounded border bg-surface-light d-flex align-center justify-space-between"
  >
    <div class="d-flex align-center">
      <v-icon color="primary" size="small" class="mr-2">mdi-cog-play-outline</v-icon>
      <div>
        <div class="text-body-small text-medium-emphasis">{{ singleLabel }}</div>
        <div class="text-body-medium font-weight-medium">
          {{ singleTriggerLabel }}
        </div>
      </div>
    </div>
    <v-chip label size="small" variant="tonal" color="primary">
      {{ triggers[0].type }}
    </v-chip>
  </div>

  <v-select
    v-else
    :label="selectLabel"
    :model-value="modelValue"
    @update:model-value="$emit('update:modelValue', $event)"
    :items="triggerOptions"
    item-title="title"
    item-value="value"
    :disabled="disabled"
    variant="outlined"
    density="compact"
    class="mt-3"
    hide-details
  />
</template>

<script lang="ts">
import { defineComponent, type PropType } from "vue";

export interface SelectableTrigger {
  id?: string;
  type: string;
  name: string;
}

export default defineComponent({
  name: "UpdateTriggerSelector",
  props: {
    modelValue: {
      type: String as PropType<string | null>,
      default: null,
    },
    triggers: {
      type: Array as PropType<SelectableTrigger[]>,
      required: true,
    },
    loading: {
      type: Boolean,
      default: false,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
    emptyMessage: {
      type: String,
      default:
        "No update trigger (docker, dockercompose, command, nomad) is configured.",
    },
    selectLabel: {
      type: String,
      default: "Trigger to execute",
    },
    singleLabel: {
      type: String,
      default: "Target trigger",
    },
    loadingText: {
      type: String,
      default: "Loading triggers...",
    },
  },
  emits: ["update:modelValue"],
  computed: {
    singleTriggerLabel(): string {
      if (this.triggers.length !== 1) return "";
      const trigger = this.triggers[0];
      return `${trigger.type} (${trigger.name})`;
    },
    triggerOptions(): Array<{ title: string; value: string }> {
      return this.triggers.map((trigger) => ({
        title: `${trigger.type} (${trigger.name})`,
        value: `${trigger.type}.${trigger.name}`,
      }));
    },
  },
});
</script>
