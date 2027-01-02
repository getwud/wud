import { defineComponent, ref } from "vue";
import { mount } from "@vue/test-utils";
import {
  applyParsedFilterQuery,
  buildFilterQuery,
  parseFilterQuery,
  useContainerFilters,
  type FilterableContainer,
} from "@/composables/useContainerFilters";

const sampleContainers: FilterableContainer[] = [
  {
    id: "1",
    name: "traefik-proxy",
    displayName: "Traefik",
    watcher: "local",
    stack: "edge",
    updateAvailable: true,
    updateKind: { kind: "tag", semverDiff: "minor" },
    labels: {
      app: "proxy",
      "com.docker.compose.project": "edge-stack",
      tier: 1,
    },
    image: {
      name: "library/traefik",
      tag: { value: "v3.1.0" },
      version: "3.1.0",
      created: "2024-03-01T00:00:00Z",
      registry: { name: "hub" },
    },
    result: {
      version: "3.2.0",
      candidates: { minor: "v3.2.0", patch: "v3.1.4" },
    },
  },
  {
    id: "2",
    name: "home-assistant",
    displayName: "Home Assistant",
    watcher: "remote",
    stack: "domotics",
    updateAvailable: true,
    updateKind: { kind: "digest", semverDiff: "rebuild" },
    labels: {
      app: "home",
      "com.docker.compose.project": "domotics-stack",
    },
    image: {
      name: "home-assistant/home-assistant",
      tag: { value: "stable" },
      version: "2026.1.0",
      created: "2024-01-15T00:00:00Z",
      registry: { name: "ghcr" },
      upstream: {
        name: "library/python",
        ref: "python:3.13-alpine",
      },
    },
    result: {
      version: "2026.1.1",
    },
  },
  {
    id: "3",
    name: "redis-cache",
    displayName: "Redis",
    watcher: "local",
    stack: "edge",
    updateAvailable: false,
    isSnoozed: true,
    snoozedVersion: "7.4.0",
    updateKind: { kind: "tag", semverDiff: "major" },
    labels: {
      app: "",
    },
    image: {
      name: "library/redis",
      tag: { value: "7.2-alpine" },
      created: "2024-02-01T00:00:00Z",
      registry: { name: "hub" },
    },
  },
  {
    id: "4",
    name: "unknown-update",
    watcher: "remote",
    updateAvailable: true,
    updateKind: { kind: "tag", semverDiff: "unknown" },
    image: {
      name: "custom/app",
      tag: { value: "latest" },
      registry: { name: "quay" },
    },
  },
];

describe("useContainerFilters", () => {
  describe("derived option lists", () => {
    it("computes sorted deduplicated registries, watchers, stacks, labels, updateCount, and updateKinds", () => {
      const containers = ref<FilterableContainer[]>(sampleContainers);
      const filters = useContainerFilters(containers);

      expect(filters.registries.value).toEqual(["ghcr", "hub", "quay"]);
      expect(filters.watchers.value).toEqual(["local", "remote"]);
      expect(filters.stacks.value).toEqual(["domotics", "edge"]);
      expect(filters.allContainerLabels.value).toEqual([
        "app",
        "com.docker.compose.project",
        "tier",
      ]);
      expect(filters.updateCount.value).toBe(3);
      // Includes digest, rebuild, minor, candidate patch; excludes unknown and non-updatable major
      expect(filters.updateKinds.value).toEqual([
        "digest",
        "minor",
        "patch",
        "rebuild",
      ]);
    });

    it("handles empty containers and missing optional fields cleanly", () => {
      const containers = ref<FilterableContainer[]>([
        { id: "empty" },
      ]);
      const filters = useContainerFilters(containers);

      expect(filters.registries.value).toEqual([]);
      expect(filters.watchers.value).toEqual([]);
      expect(filters.stacks.value).toEqual([]);
      expect(filters.allContainerLabels.value).toEqual([]);
      expect(filters.updateCount.value).toBe(0);
      expect(filters.updateKinds.value).toEqual([]);
      expect(filters.groupBy.value).toEqual([]);
    });

    it("keeps updateCount independent of active filters", () => {
      const containers = ref<FilterableContainer[]>(sampleContainers);
      const filters = useContainerFilters(containers);

      filters.watcherSelected.value = "local";
      filters.updateAvailableSelected.value = true;
      expect(filters.containersFiltered.value).toHaveLength(1);
      expect(filters.updateCount.value).toBe(3);
    });
  });

  describe("filtering", () => {
    it("filters by registry, watcher, stack, and updateAvailable", () => {
      const containers = ref<FilterableContainer[]>(sampleContainers);
      const filters = useContainerFilters(containers);

      filters.registrySelected.value = "hub";
      expect(filters.containersFiltered.value.map((c) => c.id)).toEqual([
        "3",
        "1",
      ]);

      filters.watcherSelected.value = "local";
      filters.stackSelected.value = "edge";
      expect(filters.containersFiltered.value.map((c) => c.id)).toEqual([
        "3",
        "1",
      ]);

      // Snoozed container (id=3) has updateAvailable=false and is filtered out
      filters.updateAvailableSelected.value = true;
      expect(filters.containersFiltered.value.map((c) => c.id)).toEqual(["1"]);
    });

    it("filters by updateKind for digest, semverDiff, candidates, and combinations", () => {
      const containers = ref<FilterableContainer[]>(sampleContainers);
      const filters = useContainerFilters(containers);

      filters.updateKindSelected.value = ["digest"];
      expect(filters.containersFiltered.value.map((c) => c.id)).toEqual(["2"]);

      filters.updateKindSelected.value = ["rebuild"];
      expect(filters.containersFiltered.value.map((c) => c.id)).toEqual(["2"]);

      filters.updateKindSelected.value = ["patch"];
      expect(filters.containersFiltered.value.map((c) => c.id)).toEqual(["1"]);

      filters.updateKindSelected.value = ["digest", "minor"];
      expect(filters.containersFiltered.value.map((c) => c.id)).toEqual([
        "2",
        "1",
      ]);
    });

    it("matches searchQuery across displayName, name, stack, image, tag, versions, upstream, and watcher", () => {
      const containers = ref<FilterableContainer[]>(sampleContainers);
      const filters = useContainerFilters(containers);

      const cases: Array<[string, string[]]> = [
        ["  TRAEFIK ", ["1"]],
        ["redis-cache", ["3"]],
        ["domotics", ["2"]],
        ["custom/app", ["4"]],
        ["7.2-alpine", ["3"]],
        ["2026.1.0", ["2"]],
        ["2026.1.1", ["2"]],
        ["library/python", ["2"]],
        ["python:3.13-alpine", ["2"]],
        ["remote", ["2", "4"]],
        ["nonexistent-match", []],
      ];

      for (const [query, expectedIds] of cases) {
        filters.searchQuery.value = query;
        expect(filters.containersFiltered.value.map((c) => c.id)).toEqual(
          expectedIds,
        );
      }
    });

    it("toggles stack filter via onStackChipClick", () => {
      const onQueryChange = vi.fn();
      const containers = ref<FilterableContainer[]>(sampleContainers);
      const filters = useContainerFilters(containers, { onQueryChange });

      filters.onStackChipClick("edge");
      expect(filters.stackSelected.value).toBe("edge");
      expect(onQueryChange).toHaveBeenLastCalledWith({ stack: "edge" });

      // Clicking the active stack clears it
      filters.onStackChipClick("edge");
      expect(filters.stackSelected.value).toBe("");
      expect(onQueryChange).toHaveBeenLastCalledWith({});
    });
  });

  describe("grouping and sorting", () => {
    it("sorts alphabetically by displayName/name by default and by image.created when oldestFirst is enabled", () => {
      const containers = ref<FilterableContainer[]>(sampleContainers);
      const filters = useContainerFilters(containers);

      // Default alphabetical: Home Assistant (2), Redis (3), Traefik (1), unknown-update (4)
      expect(filters.containersFiltered.value.map((c) => c.id)).toEqual([
        "2",
        "3",
        "1",
        "4",
      ]);

      // Oldest first: missing created (epoch 0 -> 4), 2024-01-15 (2), 2024-02-01 (3), 2024-03-01 (1)
      filters.oldestFirst.value = true;
      expect(filters.containersFiltered.value.map((c) => c.id)).toEqual([
        "4",
        "2",
        "3",
        "1",
      ]);
    });

    it("groups by label with dotted keys, places (empty) last, and respects sort order within groups", () => {
      const containers = ref<FilterableContainer[]>(sampleContainers);
      const filters = useContainerFilters(containers);

      filters.groupByLabel.value = "com.docker.compose.project";
      expect(filters.groupBy.value).toEqual([
        { key: "containerGroup", order: "asc" },
      ]);

      const grouped = filters.containersFiltered.value;
      expect(grouped.map((c) => [c.id, c.containerGroup])).toEqual([
        ["2", "domotics-stack"],
        ["1", "edge-stack"],
        ["3", "(empty)"],
        ["4", "(empty)"],
      ]);

      // Numeric label values are stringified; empty-string label values map to (empty)
      filters.groupByLabel.value = "tier";
      expect(
        filters.containersFiltered.value.map((c) => [c.id, c.containerGroup]),
      ).toEqual([
        ["1", "1"],
        ["2", "(empty)"],
        ["3", "(empty)"],
        ["4", "(empty)"],
      ]);

      // Empty label string maps to (empty)
      filters.groupByLabel.value = "app";
      expect(
        filters.containersFiltered.value.map((c) => [c.id, c.containerGroup]),
      ).toEqual([
        ["2", "home"],
        ["1", "proxy"],
        ["3", "(empty)"],
        ["4", "(empty)"],
      ]);

      // Clearing groupByLabel resets containerGroup to ""
      filters.groupByLabel.value = "";
      expect(filters.groupBy.value).toEqual([]);
      expect(
        filters.containersFiltered.value.every((c) => c.containerGroup === ""),
      ).toBe(true);
    });
  });

  describe("URL query parsing, building, and sync", () => {
    it("parses route query parameters including booleans, comma lists, and arrays", () => {
      expect(parseFilterQuery(undefined)).toEqual({});
      expect(parseFilterQuery(null)).toEqual({});
      expect(parseFilterQuery({})).toEqual({});

      expect(
        parseFilterQuery({
          registry: "hub",
          watcher: ["", "local"],
          stack: "edge",
          "update-kind": "minor,patch",
          "update-available": "TRUE",
          "oldest-first": "false",
          "group-by-label": "app",
        }),
      ).toEqual({
        registrySelected: "hub",
        watcherSelected: "local",
        stackSelected: "edge",
        updateKindSelected: ["minor", "patch"],
        updateAvailableSelected: true,
        oldestFirst: false,
        groupByLabel: "app",
      });

      expect(
        parseFilterQuery({
          "update-kind": ["major,minor", "digest"],
        }),
      ).toEqual({
        updateKindSelected: ["major", "minor", "digest"],
      });

      expect(
        parseFilterQuery({
          "update-kind": [],
          registry: "",
        }),
      ).toEqual({});
    });

    it("applies parsed filter query without overwriting unspecified fields", () => {
      const target = {
        registrySelected: "ghcr",
        watcherSelected: "",
        stackSelected: "",
        updateKindSelected: [] as string[],
        updateAvailableSelected: false,
        oldestFirst: false,
        groupByLabel: "",
      };

      applyParsedFilterQuery(target, {
        watcherSelected: "local",
        stackSelected: "edge",
        updateKindSelected: ["minor"],
        updateAvailableSelected: true,
        oldestFirst: true,
        groupByLabel: "app",
      });

      expect(target).toEqual({
        registrySelected: "ghcr",
        watcherSelected: "local",
        stackSelected: "edge",
        updateKindSelected: ["minor"],
        updateAvailableSelected: true,
        oldestFirst: true,
        groupByLabel: "app",
      });
    });

    it("builds query object omitting default values", () => {
      expect(
        buildFilterQuery({
          registrySelected: "",
          watcherSelected: "",
          stackSelected: "",
          updateKindSelected: [],
          updateAvailableSelected: false,
          oldestFirst: false,
          groupByLabel: "",
        }),
      ).toEqual({});

      expect(
        buildFilterQuery({
          registrySelected: "hub",
          watcherSelected: "local",
          stackSelected: "edge",
          updateKindSelected: ["minor", "patch"],
          updateAvailableSelected: true,
          oldestFirst: true,
          groupByLabel: "app",
        }),
      ).toEqual({
        registry: "hub",
        watcher: "local",
        stack: "edge",
        "update-kind": "minor,patch",
        "update-available": "true",
        "oldest-first": "true",
        "group-by-label": "app",
      });
    });

    it("hydrates composable state via applyQuery", () => {
      const containers = ref<FilterableContainer[]>(sampleContainers);
      const filters = useContainerFilters(containers);

      filters.applyQuery({
        registry: "hub",
        watcher: "local",
        stack: "edge",
        "update-kind": "minor,patch",
        "update-available": "true",
        "oldest-first": "true",
        "group-by-label": "app",
      });

      expect(filters.registrySelected.value).toBe("hub");
      expect(filters.watcherSelected.value).toBe("local");
      expect(filters.stackSelected.value).toBe("edge");
      expect(filters.updateKindSelected.value).toEqual(["minor", "patch"]);
      expect(filters.updateAvailableSelected.value).toBe(true);
      expect(filters.oldestFirst.value).toBe(true);
      expect(filters.groupByLabel.value).toBe("app");
    });

    it("invokes onQueryChange on handler mutations, skips it on search, and resets cleanly", () => {
      const onQueryChange = vi.fn();
      const containers = ref<FilterableContainer[]>(sampleContainers);
      const filters = useContainerFilters(containers, { onQueryChange });

      filters.onRegistryChanged("hub");
      expect(onQueryChange).toHaveBeenLastCalledWith({ registry: "hub" });

      filters.onWatcherChanged("local");
      expect(onQueryChange).toHaveBeenLastCalledWith({
        registry: "hub",
        watcher: "local",
      });

      filters.onStackChanged("edge");
      expect(onQueryChange).toHaveBeenLastCalledWith({
        registry: "hub",
        watcher: "local",
        stack: "edge",
      });

      filters.onUpdateKindChanged(["minor", "patch"]);
      expect(onQueryChange).toHaveBeenLastCalledWith({
        registry: "hub",
        watcher: "local",
        stack: "edge",
        "update-kind": "minor,patch",
      });

      filters.onUpdateAvailableChanged();
      filters.onOldestFirstChanged();
      filters.onGroupByLabelChanged("app");
      expect(onQueryChange).toHaveBeenLastCalledWith({
        registry: "hub",
        watcher: "local",
        stack: "edge",
        "update-kind": "minor,patch",
        "update-available": "true",
        "oldest-first": "true",
        "group-by-label": "app",
      });

      const callsBeforeSearch = onQueryChange.mock.calls.length;
      filters.onSearchChanged("traefik");
      expect(filters.searchQuery.value).toBe("traefik");
      expect(onQueryChange).toHaveBeenCalledTimes(callsBeforeSearch);

      filters.onUpdateKindChanged(null);
      expect(filters.updateKindSelected.value).toEqual([]);

      filters.onResetFilters();
      expect(filters.registrySelected.value).toBe("");
      expect(filters.watcherSelected.value).toBe("");
      expect(filters.stackSelected.value).toBe("");
      expect(filters.searchQuery.value).toBe("");
      expect(filters.updateKindSelected.value).toEqual([]);
      expect(filters.groupByLabel.value).toBe("");
      expect(filters.updateAvailableSelected.value).toBe(false);
      expect(filters.oldestFirst.value).toBe(false);
      expect(onQueryChange).toHaveBeenLastCalledWith({});
    });

    it("falls back to component $router.push when onQueryChange is not provided", () => {
      const push = vi.fn();
      const Harness = defineComponent({
        setup() {
          const containers = ref<FilterableContainer[]>(sampleContainers);
          return useContainerFilters(containers);
        },
        template: "<div />",
      });

      const wrapper = mount(Harness, {
        global: {
          mocks: { $router: { push } },
        },
      });

      wrapper.vm.onRegistryChanged("ghcr");
      expect(push).toHaveBeenCalledWith({ query: { registry: "ghcr" } });
      wrapper.unmount();
    });
  });
});
