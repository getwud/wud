import type { EventBus, ServerConfiguration } from "./types";

// 1. Module Definitions (from your old shims-vue and shims-vue-2)
declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}

// 2. Global Window Augmentation
declare global {
  interface Window {
    __WUD_BASE_PATH__?: string;
    __WUD_DEMO_MODE__?: boolean;
  }
}

// 3. Global Type Augmentation
// This tells TypeScript that these properties exist on ALL Vue components.
declare module "vue" {
  export interface ComponentCustomProperties {
    $eventBus: EventBus;

    $filters: {
      short: (str: string, length: number) => string;
      dateTime: (date: string) => string;
      date: (date: string) => string;
    };

    $serverConfig?: ServerConfiguration;
  }
}
