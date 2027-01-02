<template>
  <v-dialog
    :model-value="modelValue"
    @update:model-value="$emit('update:modelValue', $event)"
    width="500"
  >
    <v-card class="rounded-lg">
      <v-toolbar color="primary" flat>
        <v-toolbar-title class="text-white">
          <v-icon start>mdi-bell-sleep</v-icon>
          Snooze update
        </v-toolbar-title>
      </v-toolbar>
      <v-card-text class="pt-4 pb-2 text-body-large">
        <div>
          Snooze update for
          <span class="font-weight-bold">{{ container?.displayName || container?.name }}</span>:
        </div>
        <v-radio-group v-model="snoozeDuration" class="mt-3">
          <v-radio label="Until next version" value="indefinitely" />
          <v-radio label="For 1 day" value="1_day" />
          <v-radio label="For 1 week" value="1_week" />
          <v-radio label="For 1 month" value="1_month" />
        </v-radio-group>
      </v-card-text>
      <v-card-actions class="justify-end px-4 pb-4">
        <v-btn variant="outlined" @click="$emit('update:modelValue', false)">Cancel</v-btn>
        <v-btn color="primary" variant="flat" :loading="loading" @click="executeSnooze">Snooze</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script lang="ts">
import { defineComponent, PropType } from "vue";
import { snoozeContainer } from "@/services/container";

export type SnoozeDuration = "indefinitely" | "1_day" | "1_week" | "1_month";

export interface SnoozeTargetContainer {
  id: string;
  name?: string;
  displayName?: string;
  updateKind?: {
    remoteValue?: string;
  };
  result?: {
    tag?: string;
    digest?: string;
  };
}

export default defineComponent({
  name: "ContainerSnoozeDialog",

  props: {
    modelValue: {
      type: Boolean,
      default: false,
    },
    container: {
      type: Object as PropType<SnoozeTargetContainer | null>,
      default: null,
    },
  },

  emits: ["update:modelValue", "snoozed"],

  data() {
    return {
      snoozeDuration: "indefinitely" as SnoozeDuration,
      loading: false,
    };
  },

  watch: {
    modelValue(open: boolean) {
      if (open) {
        this.snoozeDuration = "indefinitely";
      }
    },
  },

  methods: {
    computeUntil(): number | undefined {
      const now = Date.now();
      if (this.snoozeDuration === "1_day") {
        return now + 24 * 60 * 60 * 1000;
      }
      if (this.snoozeDuration === "1_week") {
        return now + 7 * 24 * 60 * 60 * 1000;
      }
      if (this.snoozeDuration === "1_month") {
        return now + 30 * 24 * 60 * 60 * 1000;
      }
      return undefined;
    },

    async executeSnooze() {
      if (!this.container) return;
      this.loading = true;
      try {
        const until = this.computeUntil();
        const targetVersion =
          this.container.updateKind?.remoteValue ||
          this.container.result?.tag ||
          this.container.result?.digest;

        const updated = await snoozeContainer(this.container.id, {
          version: targetVersion,
          until,
        });

        this.$emit("snoozed", updated);
        this.$eventBus?.emit("notify", "Update snoozed successfully");
        this.$emit("update:modelValue", false);
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        this.$eventBus?.emit(
          "notify",
          `Failed to snooze update (${message})`,
          "error",
        );
      } finally {
        this.loading = false;
      }
    },
  },
});
</script>
