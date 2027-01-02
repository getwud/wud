export interface ContainerRegistry {
  name?: string;
  url?: string;
}

export interface ContainerTag {
  value?: string;
  semver?: boolean;
}

export interface ContainerDigest {
  watch?: boolean;
  value?: string;
  repo?: string;
}

export interface ContainerUpstream {
  ref?: string;
  source?: string;
  name?: string;
  registry?: {
    name?: string;
  };
  tag?: string;
  [key: string]: unknown;
}

export interface ContainerImage {
  id?: string;
  name?: string;
  path?: string;
  registry?: ContainerRegistry;
  tag?: ContainerTag;
  digest?: ContainerDigest;
  architecture?: string;
  os?: string;
  variant?: string;
  created?: string;
  version?: string | null;
  upstream?: ContainerUpstream;
  [key: string]: unknown;
}

export interface ContainerUpdateKind {
  kind?: string;
  localValue?: string;
  remoteValue?: string;
  semverDiff?: string;
}

export interface ContainerResult {
  tag?: string;
  digest?: string;
  created?: string;
  version?: string;
  link?: string;
  changelogUrl?: string;
  candidates?: Record<string, string>;
  [key: string]: unknown;
}

export interface ContainerError {
  message: string;
  [key: string]: unknown;
}

export interface Container {
  id: string;
  name?: string;
  displayName?: string;
  displayIcon?: string;
  status?: string;
  watcher?: string;
  stack?: string;
  image?: ContainerImage;
  result?: ContainerResult;
  updateAvailable?: boolean;
  updateKind?: ContainerUpdateKind;
  error?: ContainerError;
  labels?: Record<string, unknown>;
  isOfficial?: boolean;
  isCoolingDown?: boolean;
  coolingDownUntil?: number;
  isSnoozed?: boolean;
  snoozedVersion?: string | null;
  snoozedUntil?: number | null;
  upstreamUrl?: string;
  changelogUrl?: string;
  documentationUrl?: string;
  link?: string;
  [key: string]: unknown;
}

export interface ContainerTriggerConfig {
  threshold?: string;
  includebydefault?: boolean;
  [key: string]: unknown;
}

export interface ContainerTriggerItem {
  id?: string;
  type: string;
  name: string;
  configuration?: ContainerTriggerConfig;
  supportsBatch?: boolean;
}

export type SnoozeDuration = "indefinitely" | "1_day" | "1_week" | "1_month";

export interface SnoozeContainerPayload {
  version?: string;
  until?: number;
}

export interface ContainerTriggerRunRequest {
  containerId: string;
  triggerType: string;
  triggerName: string;
  overrideCooldown?: boolean;
}

export interface ContainerTriggerBatchRunRequest {
  containerIds: string[];
  triggerType: string;
  triggerName: string;
  overrideCooldown?: boolean;
}

export interface TriggerRunResult {
  status?: number;
  message?: string;
  [key: string]: unknown;
}
