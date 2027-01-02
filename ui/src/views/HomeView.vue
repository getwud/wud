<template>
  <v-container class="pa-2 py-sm-6 px-sm-4 px-md-8" max-width="1400">
    <!-- Hero Banner (Command Center) -->
    <v-sheet
      class="hero-banner pa-3 pa-sm-6 pa-md-7 mb-2 mb-sm-8 rounded-lg bg-surface position-relative overflow-hidden border elevation-1"
    >
      <div class="d-flex flex-column flex-md-row align-start align-md-center justify-space-between position-relative z-index-1">
        <div class="d-flex align-center mb-2 mb-sm-4 mb-md-0">
          <v-avatar color="primary" variant="tonal" size="52" class="d-none d-sm-inline-flex mr-4 rounded-lg">
            <v-icon size="28" color="primary">mdi-view-dashboard-outline</v-icon>
          </v-avatar>
          <div>
            <h1 class="text-title-large text-sm-headline-small font-weight-bold mb-1 text-high-emphasis">What's Up Docker?</h1>
            <p class="text-body-small text-sm-body-medium text-medium-emphasis d-flex flex-column align-start mb-0">
              <span v-if="containersToUpdateCount > 0" class="d-inline-flex align-center text-warning font-weight-medium">
                <v-icon size="16" class="mr-1">mdi-alert-circle</v-icon>
                {{ containersToUpdateCount }} update{{ containersToUpdateCount > 1 ? 's' : '' }} available for your containers
              </span>
              <span v-if="containersInErrorCount > 0" class="d-inline-flex align-center text-error font-weight-medium">
                <v-icon size="16" class="mr-1">mdi-alert</v-icon>
                {{ containersInErrorCount }} container{{ containersInErrorCount > 1 ? 's' : '' }} could not be checked for updates
              </span>
              <span
                v-if="containersToUpdateCount === 0 && containersInErrorCount === 0"
                class="d-inline-flex align-center text-success font-weight-medium"
              >
                <v-icon size="16" class="mr-1">mdi-check-circle</v-icon>
                All your containers are currently up-to-date and running smoothly
              </span>
            </p>
          </div>
        </div>

        <div class="d-flex align-center">
          <v-btn
            v-if="containersToUpdateCount > 0"
            color="primary"
            variant="flat"
            size="default"
            prepend-icon="mdi-arrow-up-bold-circle-outline"
            to="/containers?update-available=true"
            class="font-weight-bold text-none rounded-lg"
          >
            Review Updates
          </v-btn>
          <v-chip
            v-else-if="containersInErrorCount === 0"
            color="success"
            variant="tonal"
            size="default"
            prepend-icon="mdi-shield-check"
            class="font-weight-bold"
          >
            Infrastructure Healthy
          </v-chip>
        </div>
      </div>
    </v-sheet>

    <!-- 4 Command Center Cards -->
    <v-row class="dashboard-grid">
      <v-col v-for="card in kpiCards" :key="card.key" cols="12" sm="6" md="3">
        <v-card
          class="home-card pa-3 pa-sm-5 rounded-lg d-flex flex-column justify-space-between"
          elevation="2"
          :hover="Boolean(card.to)"
          :to="card.to"
        >
          <div class="metric">
            <div class="metric-icons d-sm-flex align-center justify-space-between mb-sm-3">
              <v-avatar :color="card.color" variant="tonal" size="52" class="rounded-lg">
                <v-icon size="28" :color="card.color">{{ card.icon }}</v-icon>
              </v-avatar>
              <v-icon v-if="card.to" class="text-medium-emphasis" size="20">mdi-arrow-top-right</v-icon>
            </div>
            <div class="text-title-large text-sm-display-small font-weight-bold mb-sm-1 text-high-emphasis">
              {{ card.count }}
            </div>
            <div class="text-body-small font-weight-bold text-medium-emphasis text-uppercase tracking-wider">
              {{ card.title }}
            </div>
          </div>

          <div class="mt-1 mt-sm-4 pt-sm-3 border-t">
            <div class="status-slot mb-sm-2">
              <v-btn
                v-if="card.statusAction"
                slim
                class="update-status text-none px-0 font-weight-medium"
                size="small"
                variant="text"
                :color="card.statusAction.color"
                :prepend-icon="card.statusAction.icon"
                :to="card.statusAction.to"
                :style="{
                  pointerEvents: card.statusAction.disabled ? 'none' : 'auto',
                }"
                @click.stop
              >
                ({{ card.statusAction.message }})
              </v-btn>
              <span v-else class="text-body-small text-medium-emphasis">
                <v-icon size="14" color="success" class="mr-1">mdi-check-circle-outline</v-icon>
                {{ card.statusText }}
              </span>
            </div>
            <v-btn
              v-if="card.to"
              variant="text"
              size="small"
              color="primary"
              class="px-0 text-none font-weight-medium"
              append-icon="mdi-chevron-right"
              :to="card.to"
            >
              {{ card.count }} {{ card.countLabel }}
            </v-btn>
            <span v-else class="text-body-small text-medium-emphasis font-weight-medium">
              {{ card.count }} {{ card.countLabel }}
            </span>
          </div>
        </v-card>
      </v-col>
    </v-row>
  </v-container>
</template>

<script lang="ts">
import { getContainerIcon, getAllContainers } from "@/services/container";
import { getRegistryIcon, getAllRegistries } from "@/services/registry";
import { getTriggerIcon, getAllTriggers } from "@/services/trigger";
import { getWatcherIcon, getAllWatchers } from "@/services/watcher";
import { useCurrentUser } from "@/composables/useCurrentUser";
import { getErrorMessage } from "@/utils/error";
import type { EventBus } from "@/types";
import { defineComponent } from "vue";

interface HomeRouteVm {
  containersCount: number;
  triggersCount: number;
  watchersCount: number;
  registriesCount: number;
  containersToUpdateCount: number;
  containersInErrorCount: number;
  $eventBus?: EventBus;
}

interface HomeKpiCard {
  key: string;
  title: string;
  count: number;
  countLabel: string;
  color: string;
  icon: string;
  to?: string;
  statusText?: string;
  statusAction?: {
    message: string;
    color: string;
    icon: string;
    to: string;
    disabled: boolean;
  };
}

export default defineComponent({
  setup() {
    const { currentUser, isAdmin, ensureCurrentUser } = useCurrentUser();
    return { currentUser, isAdmin, ensureCurrentUser };
  },

  data() {
    return {
      containersCount: 0,
      containersToUpdateCount: 0,
      containersInErrorCount: 0,
      triggersCount: 0,
      watchersCount: 0,
      registriesCount: 0,
      containerIcon: getContainerIcon(),
      registryIcon: getRegistryIcon(),
      triggerIcon: getTriggerIcon(),
      watcherIcon: getWatcherIcon(),
    };
  },

  computed: {
    containerUpdateStatus(): { message: string; color: string; icon: string } {
      if (this.containersToUpdateCount > 0) {
        return {
          message: `${this.containersToUpdateCount} updates available`,
          color: "warning",
          icon: "mdi-alert-circle",
        };
      }
      if (this.containersInErrorCount > 0) {
        return {
          message: `${this.containersInErrorCount} check${this.containersInErrorCount > 1 ? "s" : ""} failed`,
          color: "error",
          icon: "mdi-alert",
        };
      }
      return {
        message: "all containers are up-to-date",
        color: "success",
        icon: "mdi-check-circle",
      };
    },
    kpiCards(): HomeKpiCard[] {
      return [
        {
          key: "containers",
          title: "Containers",
          count: this.containersCount,
          countLabel: "containers",
          color: "primary",
          icon: this.containerIcon,
          to: "/containers",
          statusAction: {
            ...this.containerUpdateStatus,
            to: "/containers?update-available=true",
            disabled: this.containersToUpdateCount === 0,
          },
        },
        {
          key: "triggers",
          title: "Triggers",
          count: this.triggersCount,
          countLabel: "triggers",
          color: "warning",
          icon: this.triggerIcon,
          to: this.isAdmin ? "/configuration/triggers" : undefined,
          statusText: "Automations active",
        },
        {
          key: "watchers",
          title: "Watchers",
          count: this.watchersCount,
          countLabel: "watchers",
          color: "accent",
          icon: this.watcherIcon,
          to: this.isAdmin ? "/configuration/watchers" : undefined,
          statusText: "Polling active",
        },
        {
          key: "registries",
          title: "Registries",
          count: this.registriesCount,
          countLabel: "registries",
          color: "indigo",
          icon: this.registryIcon,
          to: this.isAdmin ? "/configuration/registries" : undefined,
          statusText: "Registries synced",
        },
      ];
    },
  },

  async mounted() {
    await this.ensureCurrentUser();
  },

  async beforeRouteEnter(to, from, next) {
    try {
      const [containers, watchers, registries, triggers] = await Promise.all([
        getAllContainers(),
        getAllWatchers(),
        getAllRegistries(),
        getAllTriggers(),
      ]);
      next((vm) => {
        const homeVm = vm as unknown as HomeRouteVm;
        homeVm.containersCount = containers.length;
        homeVm.triggersCount = triggers.length;
        homeVm.watchersCount = watchers.length;
        homeVm.registriesCount = registries.length;
        homeVm.containersToUpdateCount = containers.filter(
          (container) => container.updateAvailable,
        ).length;
        homeVm.containersInErrorCount = containers.filter((container) => container.error).length;
      });
    } catch (e: unknown) {
      next((vm) => {
        const homeVm = vm as unknown as HomeRouteVm;
        if (homeVm.$eventBus) {
          homeVm.$eventBus.emit(
            "notify",
            `Error when loading dashboard data (${getErrorMessage(e)})`,
            "error",
          );
        }
      });
    }
  },
});
</script>

<style scoped>
.hero-banner {
  background: linear-gradient(135deg, rgba(var(--v-theme-primary), 0.04) 0%, rgba(var(--v-theme-surface), 1) 100%) !important;
  border: 1px solid rgba(var(--v-border-color), 0.14) !important;
}

.hero-banner::after {
  content: "";
  position: absolute;
  top: -60%;
  right: -10%;
  width: 380px;
  height: 380px;
  background: radial-gradient(circle, rgba(var(--v-theme-primary), 0.08) 0%, transparent 70%);
  border-radius: 50%;
  pointer-events: none;
}

.z-index-1 {
  position: relative;
  z-index: 1;
}

.tracking-wider {
  letter-spacing: 0.05em;
}

.home-card {
  height: 100%;
  min-height: 190px;
  transition: all 0.25s cubic-bezier(0.4, 0, 0.2, 1);
  border: 1px solid rgba(var(--v-border-color), 0.12);
}

.home-card:hover {
  transform: translateY(-4px);
  box-shadow: 0 12px 24px -4px rgba(0, 0, 0, 0.12), 0 4px 8px -2px rgba(0, 0, 0, 0.08) !important;
  border-color: rgba(var(--v-theme-primary), 0.35);
}

.border-t {
  border-top: 1px solid rgba(var(--v-border-color), 0.08);
}

.status-slot {
  min-height: 28px;
  display: flex;
  align-items: center;
}

.update-status {
  height: auto;
  min-height: 28px;
  padding-top: 4px;
  padding-bottom: 4px;
}

.update-status :deep(.v-btn__content) {
  white-space: normal;
}

@media (width < 600px) {
  .dashboard-grid {
    --v-col-gap-y: 8px;
  }

  .home-card {
    min-height: 0;
  }

  .metric {
    display: flex;
    align-items: center;
    gap: 8px;
    overflow-wrap: anywhere;
  }

  .metric-icons {
    display: contents;
  }

  .metric-icons > .v-icon {
    order: 1;
    margin-inline-start: auto;
  }

  .metric .v-avatar {
    max-width: 28px;
    max-height: 28px;
  }

  .metric :deep(.v-avatar__underlay) {
    display: none;
  }

  .update-status {
    max-width: 100%;
    text-align: start;
  }
}
</style>
