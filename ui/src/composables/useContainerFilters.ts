import { computed, getCurrentInstance, ref, type ComputedRef, type Ref } from "vue";

export interface FilterableContainer {
  id?: string;
  name?: string;
  displayName?: string;
  watcher?: string;
  stack?: string;
  updateAvailable?: boolean;
  isSnoozed?: boolean;
  snoozedVersion?: string | null;
  labels?: Record<string, unknown>;
  image?: {
    name?: string;
    created?: string | number;
    version?: string | null;
    registry?: {
      name?: string;
    };
    tag?: {
      value?: string;
    };
    upstream?: {
      name?: string;
      ref?: string;
    };
  };
  updateKind?: {
    kind?: string;
    semverDiff?: string;
  };
  result?: {
    version?: string;
    candidates?: Record<string, string>;
  };
}

export type GroupedContainer<T extends FilterableContainer> = T & {
  containerGroup: string;
};

export interface ContainerGroupByItem {
  key: "containerGroup";
  order: "asc";
}

export interface ContainerFilterQueryState {
  registrySelected: string;
  watcherSelected: string;
  stackSelected: string;
  updateKindSelected: string[];
  updateAvailableSelected: boolean;
  oldestFirst: boolean;
  groupByLabel: string;
}

export interface ParsedContainerFilterQuery {
  registrySelected?: string;
  watcherSelected?: string;
  stackSelected?: string;
  updateKindSelected?: string[];
  updateAvailableSelected?: boolean;
  oldestFirst?: boolean;
  groupByLabel?: string;
}

export interface UseContainerFiltersOptions {
  /**
   * Optional callback invoked whenever filter state changes and URL query
   * parameters should be synced. Defaults to pushing via the active Vue
   * component instance's `$router`.
   */
  onQueryChange?: (query: Record<string, string>) => void;
}

export interface UseContainerFiltersReturn<T extends FilterableContainer> {
  registrySelected: Ref<string>;
  watcherSelected: Ref<string>;
  stackSelected: Ref<string>;
  searchQuery: Ref<string>;
  updateKindSelected: Ref<string[]>;
  updateAvailableSelected: Ref<boolean>;
  groupByLabel: Ref<string>;
  oldestFirst: Ref<boolean>;
  groupBy: ComputedRef<ContainerGroupByItem[]>;
  allContainerLabels: ComputedRef<string[]>;
  registries: ComputedRef<string[]>;
  watchers: ComputedRef<string[]>;
  stacks: ComputedRef<string[]>;
  updateCount: ComputedRef<number>;
  updateKinds: ComputedRef<string[]>;
  containersFiltered: ComputedRef<Array<GroupedContainer<T>>>;
  onRegistryChanged: (val: string) => void;
  onWatcherChanged: (val: string) => void;
  onStackChanged: (val: string) => void;
  onStackChipClick: (stackName: string) => void;
  onSearchChanged: (val: string) => void;
  onUpdateAvailableChanged: () => void;
  onOldestFirstChanged: () => void;
  onGroupByLabelChanged: (val: string) => void;
  onUpdateKindChanged: (val: string[] | null | undefined) => void;
  onResetFilters: () => void;
  applyQuery: (query: Record<string, unknown>) => void;
  updateQueryParams: () => void;
}

function firstQueryString(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    return value.find((v): v is string => typeof v === "string" && v.length > 0);
  }
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseUpdateKindQuery(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value
      .filter((v): v is string => typeof v === "string")
      .flatMap((v) => v.split(","))
      .filter(Boolean);
    return items.length > 0 ? items : undefined;
  }
  if (typeof value === "string" && value.length > 0) {
    return value.split(",").filter(Boolean);
  }
  return undefined;
}

/**
 * Parse route query parameters into typed container filter state updates.
 */
export function parseFilterQuery(
  query: Record<string, unknown> | undefined | null,
): ParsedContainerFilterQuery {
  if (!query) return {};
  const parsed: ParsedContainerFilterQuery = {};

  const registry = firstQueryString(query["registry"]);
  if (registry) parsed.registrySelected = registry;

  const watcher = firstQueryString(query["watcher"]);
  if (watcher) parsed.watcherSelected = watcher;

  const stack = firstQueryString(query["stack"]);
  if (stack) parsed.stackSelected = stack;

  const updateKinds = parseUpdateKindQuery(query["update-kind"]);
  if (updateKinds) parsed.updateKindSelected = updateKinds;

  const updateAvailable = firstQueryString(query["update-available"]);
  if (updateAvailable !== undefined) {
    parsed.updateAvailableSelected = updateAvailable.toLowerCase() === "true";
  }

  const oldestFirst = firstQueryString(query["oldest-first"]);
  if (oldestFirst !== undefined) {
    parsed.oldestFirst = oldestFirst.toLowerCase() === "true";
  }

  const groupByLabel = firstQueryString(query["group-by-label"]);
  if (groupByLabel) parsed.groupByLabel = groupByLabel;

  return parsed;
}

/**
 * Apply parsed query values onto a target object (e.g. a Vue component instance
 * inside `beforeRouteEnter`).
 */
export function applyParsedFilterQuery(
  target: Partial<ContainerFilterQueryState>,
  parsed: ParsedContainerFilterQuery,
): void {
  if (parsed.registrySelected !== undefined) {
    target.registrySelected = parsed.registrySelected;
  }
  if (parsed.watcherSelected !== undefined) {
    target.watcherSelected = parsed.watcherSelected;
  }
  if (parsed.stackSelected !== undefined) {
    target.stackSelected = parsed.stackSelected;
  }
  if (parsed.updateKindSelected !== undefined) {
    target.updateKindSelected = parsed.updateKindSelected;
  }
  if (parsed.updateAvailableSelected !== undefined) {
    target.updateAvailableSelected = parsed.updateAvailableSelected;
  }
  if (parsed.oldestFirst !== undefined) {
    target.oldestFirst = parsed.oldestFirst;
  }
  if (parsed.groupByLabel !== undefined) {
    target.groupByLabel = parsed.groupByLabel;
  }
}

/**
 * Serialize active filter state into URL query parameters, omitting defaults.
 */
export function buildFilterQuery(
  state: ContainerFilterQueryState,
): Record<string, string> {
  const query: Record<string, string> = {};
  if (state.registrySelected) query["registry"] = state.registrySelected;
  if (state.watcherSelected) query["watcher"] = state.watcherSelected;
  if (state.stackSelected) query["stack"] = state.stackSelected;
  if (state.updateKindSelected.length) {
    query["update-kind"] = state.updateKindSelected.join(",");
  }
  if (state.updateAvailableSelected) {
    query["update-available"] = String(state.updateAvailableSelected);
  }
  if (state.oldestFirst) {
    query["oldest-first"] = String(state.oldestFirst);
  }
  if (state.groupByLabel) {
    query["group-by-label"] = state.groupByLabel;
  }
  return query;
}

/**
 * Reactive container filtering, derived option lists, grouping/sorting, and
 * URL query synchronization composable.
 */
export function useContainerFilters<T extends FilterableContainer>(
  containers: Ref<T[]>,
  options: UseContainerFiltersOptions = {},
): UseContainerFiltersReturn<T> {
  const instance = getCurrentInstance();

  const registrySelected = ref("");
  const watcherSelected = ref("");
  const stackSelected = ref("");
  const searchQuery = ref("");
  const updateKindSelected = ref<string[]>([]);
  const updateAvailableSelected = ref(false);
  const groupByLabel = ref("");
  const oldestFirst = ref(false);

  const groupBy = computed<ContainerGroupByItem[]>(() =>
    groupByLabel.value ? [{ key: "containerGroup", order: "asc" }] : [],
  );

  const allContainerLabels = computed<string[]>(() => {
    const labelSet = new Set<string>();
    for (const container of containers.value) {
      for (const key of Object.keys(container.labels ?? {})) {
        labelSet.add(key);
      }
    }
    return [...labelSet].sort();
  });

  const registries = computed<string[]>(() => [
    ...new Set(
      containers.value
        .map((c) => c.image?.registry?.name)
        .filter((name): name is string => Boolean(name))
        .sort(),
    ),
  ]);

  const watchers = computed<string[]>(() => [
    ...new Set(
      containers.value
        .map((c) => c.watcher)
        .filter((w): w is string => Boolean(w))
        .sort(),
    ),
  ]);

  const stacks = computed<string[]>(() => [
    ...new Set(
      containers.value
        .map((c) => c.stack)
        .filter((s): s is string => Boolean(s))
        .sort(),
    ),
  ]);

  const updateCount = computed<number>(
    () => containers.value.filter((c) => c.updateAvailable).length,
  );

  const updateKinds = computed<string[]>(() => {
    const kinds: string[] = [];
    containers.value
      .filter((c) => c.updateAvailable)
      .forEach((c) => {
        if (c.updateKind?.kind === "digest") {
          kinds.push("digest");
        }
        if (
          c.updateKind?.semverDiff &&
          c.updateKind.semverDiff !== "unknown"
        ) {
          kinds.push(c.updateKind.semverDiff);
        }
        kinds.push(...Object.keys(c.result?.candidates || {}));
      });
    return [...new Set(kinds)].sort();
  });

  const containersFiltered = computed<Array<GroupedContainer<T>>>(() => {
    return containers.value
      .filter((c) =>
        registrySelected.value
          ? registrySelected.value === c.image?.registry?.name
          : true,
      )
      .filter((c) =>
        watcherSelected.value ? watcherSelected.value === c.watcher : true,
      )
      .filter((c) =>
        stackSelected.value ? stackSelected.value === c.stack : true,
      )
      .filter((c) => {
        if (!updateKindSelected.value.length) return true;
        return updateKindSelected.value.some((kind) =>
          kind === "digest"
            ? c.updateKind?.kind === "digest"
            : c.updateKind?.semverDiff === kind ||
              Boolean(c.result?.candidates?.[kind]),
        );
      })
      .filter((c) =>
        updateAvailableSelected.value ? Boolean(c.updateAvailable) : true,
      )
      .filter((c) => {
        if (!searchQuery.value) return true;
        const q = searchQuery.value.toLowerCase().trim();
        return Boolean(
          (c.displayName && c.displayName.toLowerCase().includes(q)) ||
            (c.name && c.name.toLowerCase().includes(q)) ||
            (c.stack && c.stack.toLowerCase().includes(q)) ||
            (c.image?.name && c.image.name.toLowerCase().includes(q)) ||
            (c.image?.tag?.value &&
              c.image.tag.value.toLowerCase().includes(q)) ||
            (c.image?.version && c.image.version.toLowerCase().includes(q)) ||
            (c.result?.version && c.result.version.toLowerCase().includes(q)) ||
            (c.image?.upstream?.name &&
              c.image.upstream.name.toLowerCase().includes(q)) ||
            (c.image?.upstream?.ref &&
              c.image.upstream.ref.toLowerCase().includes(q)) ||
            (c.watcher && c.watcher.toLowerCase().includes(q)),
        );
      })
      .map((c): GroupedContainer<T> => {
        const labelVal = groupByLabel.value
          ? c.labels?.[groupByLabel.value]
          : undefined;
        const containerGroup = groupByLabel.value
          ? labelVal !== undefined && labelVal !== null && labelVal !== ""
            ? String(labelVal)
            : "(empty)"
          : "";
        return {
          ...c,
          containerGroup,
        };
      })
      .sort((a, b) => {
        if (groupByLabel.value) {
          if (a.containerGroup !== b.containerGroup) {
            if (a.containerGroup === "(empty)") return 1;
            if (b.containerGroup === "(empty)") return -1;
            return a.containerGroup.localeCompare(b.containerGroup);
          }
        }
        const getImageTime = (item: FilterableContainer) =>
          new Date(item.image?.created || 0).getTime();
        if (oldestFirst.value) {
          return getImageTime(a) - getImageTime(b);
        }
        return (a.displayName || a.name || "").localeCompare(
          b.displayName || b.name || "",
        );
      });
  });

  function updateQueryParams(): void {
    const query = buildFilterQuery({
      registrySelected: registrySelected.value,
      watcherSelected: watcherSelected.value,
      stackSelected: stackSelected.value,
      updateKindSelected: updateKindSelected.value,
      updateAvailableSelected: updateAvailableSelected.value,
      oldestFirst: oldestFirst.value,
      groupByLabel: groupByLabel.value,
    });
    if (options.onQueryChange) {
      options.onQueryChange(query);
      return;
    }
    const router = (
      instance?.proxy as
        | {
            $router?: {
              push: (loc: { query: Record<string, string> }) => unknown;
            };
          }
        | null
        | undefined
    )?.$router;
    router?.push({ query });
  }

  function applyQuery(query: Record<string, unknown>): void {
    const parsed = parseFilterQuery(query);
    if (parsed.registrySelected !== undefined) {
      registrySelected.value = parsed.registrySelected;
    }
    if (parsed.watcherSelected !== undefined) {
      watcherSelected.value = parsed.watcherSelected;
    }
    if (parsed.stackSelected !== undefined) {
      stackSelected.value = parsed.stackSelected;
    }
    if (parsed.updateKindSelected !== undefined) {
      updateKindSelected.value = parsed.updateKindSelected;
    }
    if (parsed.updateAvailableSelected !== undefined) {
      updateAvailableSelected.value = parsed.updateAvailableSelected;
    }
    if (parsed.oldestFirst !== undefined) {
      oldestFirst.value = parsed.oldestFirst;
    }
    if (parsed.groupByLabel !== undefined) {
      groupByLabel.value = parsed.groupByLabel;
    }
  }

  function onRegistryChanged(val: string): void {
    registrySelected.value = val;
    updateQueryParams();
  }

  function onWatcherChanged(val: string): void {
    watcherSelected.value = val;
    updateQueryParams();
  }

  function onStackChanged(val: string): void {
    stackSelected.value = val;
    updateQueryParams();
  }

  function onStackChipClick(stackName: string): void {
    stackSelected.value = stackSelected.value === stackName ? "" : stackName;
    updateQueryParams();
  }

  function onSearchChanged(val: string): void {
    searchQuery.value = val;
  }

  function onUpdateAvailableChanged(): void {
    updateAvailableSelected.value = !updateAvailableSelected.value;
    updateQueryParams();
  }

  function onOldestFirstChanged(): void {
    oldestFirst.value = !oldestFirst.value;
    updateQueryParams();
  }

  function onGroupByLabelChanged(val: string): void {
    groupByLabel.value = val;
    updateQueryParams();
  }

  function onUpdateKindChanged(val: string[] | null | undefined): void {
    updateKindSelected.value = val ?? [];
    updateQueryParams();
  }

  function onResetFilters(): void {
    registrySelected.value = "";
    watcherSelected.value = "";
    stackSelected.value = "";
    searchQuery.value = "";
    updateKindSelected.value = [];
    groupByLabel.value = "";
    updateAvailableSelected.value = false;
    oldestFirst.value = false;
    updateQueryParams();
  }

  return {
    registrySelected,
    watcherSelected,
    stackSelected,
    searchQuery,
    updateKindSelected,
    updateAvailableSelected,
    groupByLabel,
    oldestFirst,
    groupBy,
    allContainerLabels,
    registries,
    watchers,
    stacks,
    updateCount,
    updateKinds,
    containersFiltered,
    onRegistryChanged,
    onWatcherChanged,
    onStackChanged,
    onStackChipClick,
    onSearchChanged,
    onUpdateAvailableChanged,
    onOldestFirstChanged,
    onGroupByLabelChanged,
    onUpdateKindChanged,
    onResetFilters,
    applyQuery,
    updateQueryParams,
  };
}
