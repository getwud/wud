<template>
  <section
    v-if="evidence"
    class="ma-3 pa-3 rounded border classification-panel"
    aria-label="Update classification"
  >
    <div class="text-caption text-medium-emphasis mb-1">
      Update classification
    </div>

    <v-chip :color="evidence.color" size="small" variant="tonal" label>
      {{ evidence.label }}
    </v-chip>

    <div class="text-body-2 mt-2">
      {{ evidence.reason }}
    </div>

    <div v-if="evidence.base" class="text-caption mt-2">
      Inherited base image:
      {{ evidence.base.changed ? "Changed" : "Unchanged" }}
      <div>{{ evidence.base.repository }}</div>
    </div>

    <div v-if="evidence.security" class="text-caption mt-2">
      {{ evidence.security.count }} corroborated CVE fixes
      <div v-if="evidence.security.status === 'incomplete'">
        Security assessment incomplete. Other fixes may exist.
      </div>
      <div v-else-if="evidence.security.status === 'no_matches'">
        No corroborated fixes found in the assessed package changes.
      </div>
    </div>

    <details v-if="evidence.changes.length" class="mt-3">
      <summary class="text-body-2 font-weight-medium">
        {{ evidence.changes.length }} package changes
      </summary>

      <div class="mt-2 classification-table">
        <table class="text-caption">
          <thead>
            <tr>
              <th scope="col">Package</th>
              <th scope="col">Installed</th>
              <th scope="col">Available</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(change, index) in evidence.changes" :key="index">
              <td>
                {{ change.package }}
                <div class="text-medium-emphasis">{{ change.type }}</div>
              </td>
              <td>{{ change.before ?? "Not present" }}</td>
              <td>{{ change.after ?? "Not present" }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>

    <details v-if="evidence.security?.fixes?.length" class="mt-3">
      <summary class="text-body-2 font-weight-medium">
        Security fix details
      </summary>

      <div
        v-for="(fix, index) in evidence.security.fixes"
        :key="index"
        class="text-caption mt-2"
      >
        <a
          v-if="advisoryUrl(fix.advisory)"
          :href="advisoryUrl(fix.advisory)"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ fix.cve }}
        </a>
        <span v-else>{{ fix.cve }}</span>
        · {{ fix.package }}
        <div>{{ fix.before }} → {{ fix.after }} (fixed in {{ fix.fixed }})</div>
      </div>
    </details>

    <details v-if="evidence.base" class="mt-3">
      <summary class="text-body-2 font-weight-medium">
        Base image evidence
      </summary>
      <div class="text-caption mt-2">
        Inherited layers:
        {{ evidence.base.installedInheritedLayers }} →
        {{ evidence.base.availableInheritedLayers }}
        <div class="digest-value">
          Installed: {{ evidence.base.installedManifest }}
        </div>
        <div class="digest-value">
          Available: {{ evidence.base.availableManifest }}
        </div>
      </div>
    </details>
  </section>
</template>

<script lang="ts">
import { defineComponent } from "vue";
import {
  updateClassification,
  securityAdvisoryUrl,
} from "@/services/updateClassification";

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
  },
  methods: {
    advisoryUrl: securityAdvisoryUrl,
  },
});
</script>

<style scoped>
.classification-panel {
  min-width: 0;
  overflow-wrap: anywhere;
}

.classification-table {
  overflow-x: auto;
}

.classification-table table {
  width: 100%;
  border-collapse: collapse;
}

.classification-table th,
.classification-table td {
  padding: 6px;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
}

summary {
  cursor: pointer;
}

.digest-value {
  overflow-wrap: anywhere;
}
</style>
