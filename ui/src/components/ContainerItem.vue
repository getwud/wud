<template>
  <div>
    <div
      v-if="
        this.groupingLabel &&
        this.previousContainer?.labels?.[this.groupingLabel] !==
          this.container.labels?.[this.groupingLabel]
      "
    >
      <div class="text-title-large">
        {{ this.groupingLabel }} =
        {{ this.container.labels?.[this.groupingLabel] ?? "(empty)" }}
      </div>
      <v-divider class="pb-3"></v-divider>
    </div>
    <v-card>
      <v-card-title
        @click="collapseDetail()"
        style="cursor: pointer"
        class="pa-3 d-flex align-center bg-surface"
      >
        <div
          class="text-body-3 d-flex align-center"
          style="gap: 5px"
        >
          <span v-if="smAndUp">
            <v-chip label color="info" variant="outlined" disabled>
              <v-icon left>mdi-update</v-icon>
              {{ container.watcher }}
            </v-chip>
            /
          </span>
          <span v-if="mdAndUp">
            <v-chip label color="info" variant="outlined" disabled>
              <IconRenderer 
                v-if="smAndUp" 
                :icon="registryIcon"
                :size="24"
                :margin-right="8"
              />
              {{ container.image.registry.name }}
            </v-chip>
            /
          </span>
          <span v-if="container.stack">
            <v-chip label color="secondary" variant="tonal" size="small">
              <v-icon start size="small">mdi-layers-outline</v-icon>
              {{ container.stack }}
            </v-chip>
            /
          </span>
          <v-chip label color="info" variant="outlined" disabled>
            <IconRenderer 
              v-if="smAndUp" 
              :icon="container.displayIcon"
              :size="24"
              :margin-right="8"
            />
            <span style="overflow: hidden; text-overflow: ellipsis">
              {{ container.displayName }}
            </span>
          </v-chip>
          <span>
            :
            <v-chip label variant="outlined" color="info" disabled>
              {{ currentVersion }}
            </v-chip>
          </span>
          <v-tooltip v-if="container.isOfficial" bottom>
            <template v-slot:activator="{ props }">
              <v-chip
                label
                variant="outlined"
                color="info"
                class="ml-1"
                v-bind="props"
              >
                <v-icon start size="small">mdi-check-decagram</v-icon>
                Official
              </v-chip>
            </template>
            <span class="text-body-small">Official Docker Image</span>
          </v-tooltip>
          <v-tooltip v-if="container.image.upstream" bottom>
            <template v-slot:activator="{ props }">
              <v-chip
                label
                variant="outlined"
                color="info"
                class="ml-1"
                v-bind="props"
              >
                <v-icon start size="small">mdi-source-branch</v-icon>
                <span v-if="smAndUp">Tracks {{ container.image.upstream.name }}</span>
              </v-chip>
            </template>
            <span class="text-body-small">
              Locally built image tracking upstream
              {{ container.image.upstream.name }}:{{ container.image.upstream.tag }}.
              Updates require a rebuild.
            </span>
          </v-tooltip>
          <span v-if="smAndUp && container.updateAvailable" class="d-flex align-center" style="gap: 4px">
            <v-icon>mdi-arrow-right</v-icon>
            <v-tooltip bottom>
              <template v-slot:activator="{ props }">
                <v-chip
                  label
                  variant="outlined"
                  :color="newVersionClass"
                  v-bind="props"
                  @click="
                    copyToClipboard('container new version', formattedNewVersion.copyValue);
                    $event.stopImmediatePropagation();
                  "
                >
                  {{ newVersion }}
                  <v-icon end size="small">mdi-clipboard-outline</v-icon>
                </v-chip>
              </template>
              <span class="text-body-small">{{ newVersionTooltip }}</span>
            </v-tooltip>
          </span>
        </div>
        
        <v-spacer />
        
        <div class="d-flex align-center" style="gap: 8px">
          <span
            v-if="smAndUp && oldestFirst"
            class="text-body-small"
          >
            {{ this.$filters.date(container.image.created) }}
          </span>

          <v-icon>{{
            showDetail ? "mdi-chevron-up" : "mdi-chevron-down"
          }}</v-icon>
        </div>
      </v-card-title>
      <transition name="expand-transition">
        <div v-show="showDetail">
          <v-tabs
            :stacked="smAndUp"
            fixed-tabs
            v-model="tab"
            ref="tabs"
          >
            <v-tab v-if="container.result">
              <span v-if="smAndUp">Update</span>
              <v-icon>mdi-package-down</v-icon>
            </v-tab>
            <v-tab>
              <span v-if="smAndUp">Triggers</span>
              <v-icon>mdi-bell-ring</v-icon>
            </v-tab>
            <v-tab>
              <span v-if="smAndUp">Image</span>
              <v-icon>mdi-package-variant-closed</v-icon>
            </v-tab>
            <v-tab>
              <span v-if="smAndUp">Container</span>
              <IconRenderer 
                :icon="container.displayIcon"
                :size="24"
                :margin-right="8"
              />
            </v-tab>
            <v-tab v-if="container.error">
              <span v-if="smAndUp">Error</span>
              <v-icon>mdi-alert</v-icon>
            </v-tab>
          </v-tabs>

          <v-window v-model="tab">
            <v-window-item v-if="container.result">
              <container-update
                :result="container.result"
                :semver="container.image.tag.semver"
                :update-kind="container.updateKind"
                :update-available="container.updateAvailable"
                :is-cooling-down="container.isCoolingDown"
                :cooling-down-until="container.coolingDownUntil"
                :upstream="container.image.upstream"
                :can-write="canWrite"
                @override-cooldown="dialogUpdate = true"
              />
            </v-window-item>
            <v-window-item>
              <container-triggers :container="container" />
            </v-window-item>
            <v-window-item>
              <container-image :image="container.image" />
            </v-window-item>
            <v-window-item>
              <container-detail :container="container" />
            </v-window-item>
            <v-window-item v-if="container.error">
              <container-error :error="container.error" />
            </v-window-item>
          </v-window>

          <v-card-actions>
            <v-row>
              <v-col class="text-center">
                <v-btn
                  v-if="(container.updateAvailable || container.isCoolingDown) && canWrite"
                  small
                  color="primary"
                  variant="flat"
                  class="mr-2"
                  :title="container.isCoolingDown ? (container.image.upstream ? 'Override cooldown and rebuild' : 'Override cooldown and update') : container.image.upstream ? 'Rebuild from the new upstream version' : 'Update container'"
                  @click="dialogUpdate = true"
                >
                  {{ container.isCoolingDown ? (container.image.upstream ? 'Rebuild now' : 'Update now') : container.image.upstream ? 'Rebuild' : 'Update' }}
                  <v-icon right>{{ container.isCoolingDown ? 'mdi-lightning-bolt' : container.image.upstream ? 'mdi-source-branch' : 'mdi-package-down' }}</v-icon>
                </v-btn>

                <v-btn
                  v-if="docUrl"
                  small
                  color="secondary"
                  variant="outlined"
                  class="mr-2"
                  title="Documentation"
                  :href="docUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Docs
                  <v-icon right>mdi-book-open-page-variant</v-icon>
                </v-btn>

                <v-btn
                  v-if="safeChangelogUrl"
                  small
                  color="secondary"
                  variant="outlined"
                  class="mr-2"
                  :title="container.updateAvailable ? ('Release notes' + (container.result?.tag ? ' (' + container.result.tag + ')' : '')) : 'Changelog'"
                  :href="safeChangelogUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {{ container.updateAvailable ? 'Release notes' : 'Changelog' }}
                  <v-icon right>mdi-history</v-icon>
                </v-btn>

                <v-btn
                  v-if="safeUpstreamUrl"
                  small
                  color="secondary"
                  variant="outlined"
                  class="mr-2"
                  title="Source Code"
                  :href="safeUpstreamUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Source
                  <v-icon right>mdi-code-tags</v-icon>
                </v-btn>

                <v-dialog
                  v-model="dialogDelete"
                  width="500"
                  v-if="deleteEnabled"
                >
                  <template v-slot:activator="{ props }">
                    <v-btn
                      small
                      color="error"
                      variant="outlined"
                      v-bind="props"
                    >
                      Delete
                      <v-icon right>mdi-delete</v-icon>
                    </v-btn>
                  </template>

                  <v-card class="text-center">
                    <v-app-bar color="error" dark flat dense>
                      <v-toolbar-title class="text-body-large">
                        Delete the container?
                      </v-toolbar-title>
                    </v-app-bar>
                    <v-card-subtitle class="text-body-medium">
                      <v-row class="mt-2" no-gutters>
                        <v-col>
                          Delete
                          <span class="font-weight-bold error--text">{{
                            container.name
                          }}</span>
                          from the list?
                          <br />
                          <span class="font-italic"
                            >(The real container won't be deleted)</span
                          >
                        </v-col>
                      </v-row>
                      <v-row>
                        <v-col class="text-center">
                          <v-btn variant="outlined" @click="dialogDelete = false" small>
                            Cancel
                          </v-btn>
                          &nbsp;
                          <v-btn
                            color="error"
                            small
                            @click="
                              dialogDelete = false;
                              deleteContainer();
                            "
                          >
                            Delete
                          </v-btn>
                        </v-col>
                      </v-row>
                    </v-card-subtitle>
                  </v-card>
                </v-dialog>

                <container-update-dialog
                  v-if="(container.updateAvailable || container.isCoolingDown) && canWrite"
                  v-model="dialogUpdate"
                  :container="container"
                  :new-version="newVersion"
                />
              </v-col>
            </v-row>
          </v-card-actions>
        </div>
      </transition>
    </v-card>
  </div>
</template>

<script lang="ts">
import { useDisplay } from "vuetify";
import { getRegistryProviderIcon } from "@/services/registry";
import { getUser } from "@/services/auth";
import { copyToClipboard } from "@/services/clipboard";
import { getSafeExternalUrl } from "@/services/url";
import {
  formatCurrentVersion,
  formatNewVersion,
  FormattedNewVersion,
  VersionFilters,
} from "@/services/version";
import ContainerDetail from "@/components/ContainerDetail.vue";
import ContainerError from "@/components/ContainerError.vue";
import ContainerImage from "@/components/ContainerImage.vue";
import ContainerTriggers from "@/components/ContainerTriggers.vue";
import ContainerUpdate from "@/components/ContainerUpdate.vue";
import ContainerUpdateDialog from "@/components/ContainerUpdateDialog.vue";
import IconRenderer from "@/components/IconRenderer.vue";
import { defineComponent } from "vue";

export default defineComponent({
  setup() {
    const { smAndUp, mdAndUp } = useDisplay();
    return { smAndUp, mdAndUp };
  },
  components: {
    ContainerDetail,
    ContainerError,
    ContainerImage,
    ContainerTriggers,
    ContainerUpdate,
    ContainerUpdateDialog,
    IconRenderer,
  },

  props: {
    container: {
      type: Object,
      required: true,
    },
    previousContainer: {
      type: Object,
      required: false,
    },
    groupingLabel: {
      type: String,
      required: true,
    },
    oldestFirst: {
      type: Boolean,
      required: false,
    },
    canWriteProp: {
      type: Boolean,
      required: false,
      default: undefined,
    },
  },
  data() {
    return {
      showDetail: false,
      dialogDelete: false,
      dialogUpdate: false,
      tab: 0,
      deleteEnabled: false,
      currentUser: null as any,
    };
  },
  computed: {
    canWrite(): boolean {
      if (this.canWriteProp !== undefined) {
        return this.canWriteProp;
      }
      if (!this.currentUser) return true;
      return this.currentUser.role === "admin" || this.currentUser.role === "rw";
    },

    registryIcon() {
      return getRegistryProviderIcon(this.container.image.registry.name);
    },

    osIcon() {
      let icon = "mdi-help";
      switch (this.container.image.os) {
        case "linux":
          icon = "mdi-linux";
          break;
        case "windows":
          icon = "mdi-microsoft-windows";
          break;
      }
      return icon;
    },

    currentVersion(): string {
      return (
        formatCurrentVersion(this.container).inlineLabel ||
        this.container.image?.tag?.value ||
        ""
      );
    },

    formattedNewVersion(): FormattedNewVersion {
      const filters =
        (this as unknown as { $filters?: VersionFilters }).$filters || {};
      return formatNewVersion(this.container, 15, filters);
    },

    newVersion(): string {
      return this.formattedNewVersion.inlineLabel;
    },

    newVersionTooltip(): string {
      if (this.formattedNewVersion.tooltip) {
        return `${this.formattedNewVersion.tooltip} — click to copy`;
      }
      return "Copy to clipboard";
    },

    newVersionClass() {
      let color = "warning";
      if (this.container.updateKind?.semverDiff) {
        switch (this.container.updateKind.semverDiff) {
          case "major":
            color = "error";
            break;
          case "minor":
            color = "warning";
            break;
          case "patch":
            color = "success";
            break;
          case "rebuild":
          case "same":
            color = "info";
            break;
        }
      }
      return color;
    },

    docUrl(): string | undefined {
      return getSafeExternalUrl(
        this.container.documentationUrl || this.container.link
      );
    },

    safeChangelogUrl(): string | undefined {
      const raw = this.container.updateAvailable
        ? this.container.result?.changelogUrl || this.container.changelogUrl
        : this.container.changelogUrl;
      return getSafeExternalUrl(raw);
    },

    safeUpstreamUrl(): string | undefined {
      return getSafeExternalUrl(this.container.upstreamUrl);
    },
  },

  methods: {
    async deleteContainer() {
      this.$emit("delete-container");
    },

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

    collapseDetail() {
      // Prevent collapse when selecting text only
      if (window.getSelection()?.type !== "Range") {
        this.showDetail = !this.showDetail;
      }

      // Hack because of a render bug on tabs inside a collapsible element
      if ((this.$refs.tabs as any) && (this.$refs.tabs as any).onResize) {
        (this.$refs.tabs as any).onResize();
      }
    },

    normalizeFontawesome(iconString: string, prefix: string) {
      return `${prefix} fa-${iconString.replace(`${prefix}:`, "")}`;
    },
  },

  async mounted() {
    this.deleteEnabled = (this as any).$serverConfig?.feature?.delete || false;
    try {
      this.currentUser = await getUser();
    } catch {
      // ignore
    }
  },
});
</script>

<style scoped>
.v-chip--disabled {
  opacity: 1;
  pointer-events: none;
  -webkit-user-select: none;
  -moz-user-select: none;
  -ms-user-select: none;
  user-select: none;
}
</style>
