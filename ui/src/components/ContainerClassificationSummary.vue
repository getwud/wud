<template>
  <div
    v-if="evidence"
    class="classification-summary d-flex flex-column align-start"
    data-testid="update-classification-summary"
  >
    <v-chip
      :color="evidence.color"
      :title="evidence.reason"
      size="x-small"
      variant="tonal"
      label
    >
      {{ evidence.label }}
    </v-chip>

    <span v-if="summary" class="text-caption text-medium-emphasis">
      {{ summary }}
    </span>
  </div>
</template>

<script lang="ts">
import { defineComponent } from "vue";
import { updateClassification } from "@/services/updateClassification";

export default defineComponent({
  props: {
    container: {
      type: Object,
      default: null,
    },
  },
  computed: {
    evidence() {
      return updateClassification(this.container);
    },
    summary(): string {
      const evidence = this.evidence;

      if (!evidence) return "";

      const parts: string[] = [];

      if (evidence.security?.count) {
        const count = evidence.security.count;
        parts.push(`${count} CVE ${count === 1 ? "fix" : "fixes"}`);
      }

      if (evidence.changes.length) {
        const count = evidence.changes.length;
        parts.push(`${count} package ${count === 1 ? "change" : "changes"}`);
      }

      if (evidence.base?.changed) {
        parts.push("Base changed");
      }

      if (evidence.security?.status === "incomplete") {
        parts.push("Security assessment incomplete");
      }

      return parts.join(" · ");
    },
  },
});
</script>

<style scoped>
.classification-summary {
  min-width: 0;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
  gap: 2px;
  margin-top: 4px;
}
</style>
