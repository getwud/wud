import type { Container } from "./container";

export type EventBusCallback = (...args: unknown[]) => void;

export interface EventBus {
  emit: (event: string, ...args: unknown[]) => void;
  on: (event: string, callback: EventBusCallback) => void;
  off: (event: string, callback: EventBusCallback) => void;
}

export type NotifyLevel = "info" | "success" | "warning" | "error" | string;

export interface NotifyPayload {
  message: string;
  level?: NotifyLevel;
}

export type SseConnectionState = "connected" | "reconnecting" | "offline";

export interface SseEvent<T = unknown> {
  type: string;
  data: T;
}

export type SseEventCallback<T = unknown> = (data: T) => void;

export interface WatchStartEvent {
  total?: number;
  watcher?: string;
}

export interface WatchProgressEvent {
  container?: Container;
  watcher?: string;
  processed: number;
  total: number;
}

export interface WatchStopEvent {
  watcher?: string;
  processed: number;
  total: number;
}

export interface ContainerReportEvent {
  container?: Container;
  changed?: boolean;
}
