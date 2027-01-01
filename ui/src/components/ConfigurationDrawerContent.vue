<template>
  <div class="configuration-drawer-content pa-4">
    <!-- Item Header Summary -->
    <div class="d-flex align-center mb-4 pa-3 rounded-lg bg-surface border">
      <IconRenderer
        v-if="item.icon"
        :icon="item.icon"
        :size="36"
        :margin-right="12"
        class="flex-shrink-0"
      />
      <v-icon
        v-else-if="fallbackIcon"
        :icon="fallbackIcon"
        size="36"
        class="mr-3 text-primary flex-shrink-0"
      />
      <div class="overflow-hidden">
        <div class="text-title-medium font-weight-bold text-truncate">
          {{ item.name || item.id }}
        </div>
        <div class="d-flex align-center gap-1 mt-1">
          <v-chip label color="primary" size="x-small" variant="tonal" class="font-weight-medium">
            {{ item.type }}
          </v-chip>
          <span class="text-body-small text-medium-emphasis ml-2" v-if="item.id && item.id !== item.name">
            ID: {{ item.id }}
          </span>
        </div>
      </div>
    </div>

    <!-- Actions Slot (e.g. Test Trigger button) -->
    <div v-if="$slots.actions" class="mb-4">
      <slot name="actions"></slot>
    </div>

    <!-- Configuration Section Header -->
    <div class="d-flex align-center justify-space-between mb-2">
      <span class="text-title-small font-weight-bold text-medium-emphasis">
        Configuration Parameters
      </span>
      <v-chip size="x-small" variant="outlined" class="text-medium-emphasis">
        {{ configurationItems.length }} {{ configurationItems.length === 1 ? 'entry' : 'entries' }}
      </v-chip>
    </div>

    <!-- Configuration Key-Value Table/List -->
    <v-card variant="outlined" rounded="lg" class="bg-surface overflow-hidden">
      <ConfigurationParamsList
        :items="configurationItems"
        @copy="copyValue"
      />
    </v-card>
  </div>
</template>

<script lang="ts">
import ConfigurationParamsList from "@/components/ConfigurationParamsList.vue";
import IconRenderer from "@/components/IconRenderer.vue";
import { copyAndNotify } from "@/services/clipboard";
import { flattenConfiguration, type ConfigurationParam } from "@/utils/configuration";
import { defineComponent } from "vue";

export default defineComponent({
  name: "ConfigurationDrawerContent",
  components: {
    ConfigurationParamsList,
    IconRenderer,
  },
  props: {
    item: {
      type: Object,
      required: true,
    },
    fallbackIcon: {
      type: String,
      default: "",
    },
  },
  computed: {
    configurationItems(): ConfigurationParam[] {
      return flattenConfiguration(this.item.configuration || {});
    },
  },
  methods: {
    async copyValue(key: string, value: unknown) {
      await copyAndNotify(this.$eventBus, key, value);
    },
  },
});
</script>
