/* eslint-disable */
import type { ServerConfiguration } from "./services/server";

// 1. Module Definitions (from your old shims-vue and shims-vue-2)
declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<{}, {}, any>;
  export default component;
}

// 2. Global Type Augmentation
// This tells TypeScript that these properties exist on ALL Vue components.
declare module "vue" {
  export interface ComponentCustomProperties {
    $eventBus: {
      emit: (event: string, ...args: any[]) => void;
      on: (event: string, callback: (...args: any[]) => void) => void;
      off: (event: string, callback: (...args: any[]) => void) => void;
    };

    $filters: {
      short: (str: string, length: number) => string;
      dateTime: (date: string) => string;
      date: (date: string) => string;
    };

    $serverConfig?: ServerConfiguration;
  }
}
