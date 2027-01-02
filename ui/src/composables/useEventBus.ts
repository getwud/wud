import { ref } from "vue";
import type { EventBus, EventBusCallback } from "@/types";

// Global event bus using reactive refs
const events = ref<Record<string, EventBusCallback[]>>({});

export function useEventBus(): EventBus {
  const emit = (event: string, ...args: unknown[]) => {
    if (events.value[event]) {
      events.value[event].forEach((callback) => callback(...args));
    }
  };

  const on = (event: string, callback: EventBusCallback) => {
    if (!events.value[event]) {
      events.value[event] = [];
    }
    events.value[event].push(callback);
  };

  const off = (event: string, callback: EventBusCallback) => {
    if (events.value[event]) {
      const index = events.value[event].indexOf(callback);
      if (index > -1) {
        events.value[event].splice(index, 1);
      }
    }
  };

  return {
    emit,
    on,
    off,
  };
}
