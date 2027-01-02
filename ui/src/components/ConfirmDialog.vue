<template>
  <v-dialog
    :model-value="modelValue"
    @update:model-value="$emit('update:modelValue', $event)"
    :max-width="maxWidth"
  >
    <v-card rounded="lg" class="pa-2">
      <v-card-title :class="[`text-${confirmColor}`, 'd-flex align-center']">
        <v-icon
          v-if="icon"
          :icon="icon"
          :class="['mr-2', `text-${confirmColor}`]"
        ></v-icon>
        {{ title }}
      </v-card-title>
      <v-card-text>
        <slot />
      </v-card-text>
      <v-card-actions class="px-4 pb-3">
        <v-spacer></v-spacer>
        <v-btn variant="text" @click="$emit('update:modelValue', false)">
          {{ cancelText }}
        </v-btn>
        <v-btn
          :color="confirmColor"
          variant="flat"
          :loading="loading"
          @click="$emit('confirm')"
        >
          {{ confirmText }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script lang="ts">
import { defineComponent } from "vue";

export default defineComponent({
  name: "ConfirmDialog",
  props: {
    modelValue: {
      type: Boolean,
      default: false,
    },
    title: {
      type: String,
      required: true,
    },
    icon: {
      type: String,
      default: "",
    },
    confirmText: {
      type: String,
      default: "Confirm",
    },
    confirmColor: {
      type: String,
      default: "error",
    },
    cancelText: {
      type: String,
      default: "Cancel",
    },
    loading: {
      type: Boolean,
      default: false,
    },
    maxWidth: {
      type: [Number, String],
      default: 400,
    },
  },
  emits: ["update:modelValue", "confirm"],
});
</script>
