<template>
  <v-list density="compact">
    <v-list-item>
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-identifier</v-icon>
      </template>
      <v-list-item-title>Id</v-list-item-title>
      <v-list-item-subtitle>
        {{ container.id }}
        <v-tooltip bottom>
          <template v-slot:activator="{ props }">
            <v-btn
              variant="text"
              size="small"
              icon
              v-bind="props"
              @click="copyToClipboard('container id', container.id)"
            >
              <v-icon size="small">mdi-clipboard</v-icon>
            </v-btn>
          </template>
          <span class="text-body-small">Copy to clipboard</span>
        </v-tooltip>
      </v-list-item-subtitle>
    </v-list-item>
    <v-list-item>
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-pencil</v-icon>
      </template>
      <v-list-item-title>Name</v-list-item-title>
      <v-list-item-subtitle>{{ container.name }}</v-list-item-subtitle>
    </v-list-item>
    <v-list-item v-if="container.stack">
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-layers-outline</v-icon>
      </template>
      <v-list-item-title>Stack</v-list-item-title>
      <v-list-item-subtitle>{{ container.stack }}</v-list-item-subtitle>
    </v-list-item>
    <v-list-item>
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-restart</v-icon>
      </template>
      <v-list-item-title>Status</v-list-item-title>
      <v-list-item-subtitle>{{ container.status }}</v-list-item-subtitle>
    </v-list-item>
    <v-list-item>
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-update</v-icon>
      </template>
      <v-list-item-title>Watcher</v-list-item-title>
      <v-list-item-subtitle>
        <router-link to="/configuration/watchers">{{
          container.watcher
        }}</router-link>
      </v-list-item-subtitle>
    </v-list-item>
    <v-list-item v-if="container.includeTags">
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-tag</v-icon>
      </template>
      <v-list-item-title>
        Include tags
        <v-tooltip bottom>
          <template v-slot:activator="{ props }">
            <v-btn
              x-small
              icon
              v-bind="props"
              href="https://regex101.com"
              target="_blank"
              rel="noopener noreferrer"
            >
              <v-icon>mdi-regex</v-icon>
            </v-btn>
          </template>
          <span>Test on regex101.com</span>
        </v-tooltip>
      </v-list-item-title>
      <v-list-item-subtitle>{{ container.includeTags }}</v-list-item-subtitle>
    </v-list-item>
    <v-list-item v-if="container.excludeTags">
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-tag-off</v-icon>
      </template>
      <v-list-item-title>
        Exclude tags
        <v-tooltip bottom>
          <template v-slot:activator="{ props }">
            <v-btn
              x-small
              icon
              v-bind="props"
              href="https://regex101.com"
              target="_blank"
              rel="noopener noreferrer"
            >
              <v-icon>mdi-regex</v-icon>
            </v-btn>
          </template>
          <span>Test on regex101.com</span>
        </v-tooltip>
      </v-list-item-title>
      <v-list-item-subtitle>{{ container.excludeTags }}</v-list-item-subtitle>
    </v-list-item>
    <v-list-item v-if="container.transformTags">
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-tag-arrow-right</v-icon>
      </template>
      <v-list-item-title>Transform tags</v-list-item-title>
      <v-list-item-subtitle>{{
        container.transformTags
      }}</v-list-item-subtitle>
    </v-list-item>
    <v-list-item v-if="container.isOfficial">
      <template v-slot:prepend>
        <v-icon color="primary">mdi-check-decagram</v-icon>
      </template>
      <v-list-item-title>Official</v-list-item-title>
      <v-list-item-subtitle>Official Docker Image</v-list-item-subtitle>
    </v-list-item>
    <v-list-item v-if="safeDocumentationUrl">
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-book-open-page-variant</v-icon>
      </template>
      <v-list-item-title>Documentation</v-list-item-title>
      <v-list-item-subtitle>
        <a
          :href="safeDocumentationUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="text-break"
          >{{ safeDocumentationUrl
          }}<v-icon size="x-small" class="ml-1">mdi-open-in-new</v-icon></a
        >
      </v-list-item-subtitle>
    </v-list-item>
    <v-list-item v-if="safeChangelogUrl">
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-history</v-icon>
      </template>
      <v-list-item-title>{{ container.updateAvailable ? 'Release notes' : 'Changelog' }}</v-list-item-title>
      <v-list-item-subtitle>
        <a
          :href="safeChangelogUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="text-break"
          >{{ safeChangelogUrl
          }}<v-icon size="x-small" class="ml-1">mdi-open-in-new</v-icon></a
        >
      </v-list-item-subtitle>
    </v-list-item>
    <v-list-item v-if="safeUpstreamUrl">
      <template v-slot:prepend>
        <v-icon color="secondary">mdi-code-tags</v-icon>
      </template>
      <v-list-item-title>Source Code</v-list-item-title>
      <v-list-item-subtitle>
        <a
          :href="safeUpstreamUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="text-break"
          >{{ safeUpstreamUrl
          }}<v-icon size="x-small" class="ml-1">mdi-open-in-new</v-icon></a
        >
      </v-list-item-subtitle>
    </v-list-item>
  </v-list>
</template>
<script lang="ts">
import { defineComponent } from "vue";
import { copyToClipboard } from "@/services/clipboard";
import { getSafeExternalUrl } from "@/services/url";

export default defineComponent({
  props: {
    container: {
      type: Object,
      required: true,
    },
  },
  data() {
    return {};
  },
  computed: {
    safeDocumentationUrl(): string | undefined {
      return getSafeExternalUrl(this.container?.documentationUrl);
    },
    safeChangelogUrl(): string | undefined {
      const raw = this.container?.updateAvailable
        ? this.container?.result?.changelogUrl || this.container?.changelogUrl
        : this.container?.changelogUrl;
      return getSafeExternalUrl(raw);
    },
    safeUpstreamUrl(): string | undefined {
      return getSafeExternalUrl(this.container?.upstreamUrl);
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
