<template>
  <v-list density="compact">
    <v-list-item>
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-identifier</v-icon>
      </template>
      <v-list-item-title>
        Id
        <v-tooltip bottom>
          <template v-slot:activator="{ props }">
            <v-btn
              variant="text"
              size="small"
              icon
              v-bind="props"
              @click="copyToClipboard('image id', image.id)"
            >
              <v-icon size="small">mdi-clipboard</v-icon>
            </v-btn>
          </template>
          <span class="text-caption">Copy to clipboard</span>
        </v-tooltip>
      </v-list-item-title>
      <v-list-item-subtitle>{{ image.id }}</v-list-item-subtitle>
    </v-list-item>
    <v-list-item>
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-pencil</v-icon>
      </template>
      <v-list-item-title>Name</v-list-item-title>
      <v-list-item-subtitle>{{ image.name }}</v-list-item-subtitle>
    </v-list-item>
    <v-list-item>
      <template v-slot:prepend>
        <v-icon color="secondary">{{ registryIcon }}</v-icon>
      </template>
      <v-list-item-title>Registry</v-list-item-title>
      <v-list-item-subtitle>{{ image.registry.name }}</v-list-item-subtitle>
    </v-list-item>
    <v-list-item>
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-tag</v-icon>
      </template>
      <v-list-item-title>
        Configured tag &nbsp;<v-chip v-if="image.tag.semver" size="x-small" variant="outlined" color="success" label
          >semver</v-chip
        >
      </v-list-item-title>
      <v-list-item-subtitle>
        {{ image.tag.value }}
      </v-list-item-subtitle>
    </v-list-item>
    <v-list-item v-if="image.upstream">
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-source-branch</v-icon>
      </template>
      <v-list-item-title>
        Tracks upstream image &nbsp;<v-chip
          size="x-small"
          variant="outlined"
          color="info"
          label
          >{{ image.upstream.source === "oci" ? "OCI base image" : "label" }}</v-chip
        >
      </v-list-item-title>
      <v-list-item-subtitle>
        {{ image.upstream.registry.name }} / {{ image.upstream.name }}:{{
          image.upstream.tag
        }}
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
    <v-list-item v-if="image.version">
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-package-variant</v-icon>
      </template>
      <v-list-item-title>Version (publisher metadata)</v-list-item-title>
      <v-list-item-subtitle>
        {{ image.version }}
      </v-list-item-subtitle>
    </v-list-item>
    <v-list-item v-if="image.digest.value">
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-function-variant</v-icon>
      </template>
      <v-list-item-title>
        Digest
        <v-tooltip bottom>
          <template v-slot:activator="{ props }">
            <v-btn
              variant="text"
              size="small"
              icon
              v-bind="props"
              @click="copyToClipboard('image digest', image.digest.value)"
            >
              <v-icon size="small">mdi-clipboard</v-icon>
            </v-btn>
          </template>
          <span class="text-caption">Copy to clipboard</span>
        </v-tooltip>
      </v-list-item-title>
      <v-list-item-subtitle>
        {{ image.digest.value }}
      </v-list-item-subtitle>
    </v-list-item>
    <v-list-item>
      <template v-slot:prepend>
        <v-icon color="secondary">{{ osIcon }}</v-icon>
      </template>
      <v-list-item-title>OS / Architecture</v-list-item-title>
      <v-list-item-subtitle
        >{{ image.os }} / {{ image.architecture }}</v-list-item-subtitle
      >
    </v-list-item>
    <v-list-item v-if="image.created">
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-calendar</v-icon>
      </template>
      <v-list-item-title>Created</v-list-item-title>
      <v-list-item-subtitle>{{
        $filters.date(image.created)
      }}</v-list-item-subtitle>
    </v-list-item>
  </v-list>
</template>

<script lang="ts">
import { resolvedVersionDetails } from "@/services/versionEvidence";
import { getRegistryProviderIcon } from "@/services/registry";
import { copyToClipboard } from "@/services/clipboard";
import { defineComponent } from "vue";

export default defineComponent({
  props: {
    versionContainer: {
      type: Object,
      default: null,
    },
    image: {
      type: Object,
      required: true,
    },
  },
  data() {
    return {};
  },
  computed: {
    versionDetails() {
      return resolvedVersionDetails(
        this.versionContainer,
        "installed",
      );
    },
    registryIcon() {
      return getRegistryProviderIcon(this.image.registry.name);
    },

    osIcon() {
      let icon = "mdi-help";
      switch (this.image.os) {
        case "linux":
          icon = "mdi-linux";
          break;
        case "windows":
          icon = "mdi-microsoft-windows";
          break;
      }
      return icon;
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
