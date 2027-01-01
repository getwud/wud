import { mount } from "@vue/test-utils";
import ConfigurationWatchersView from "@/views/ConfigurationWatchersView.vue";
import ConfigurationResourceView from "@/components/ConfigurationResourceView.vue";
import * as watcherService from "@/services/watcher";

vi.mock("@/services/watcher", () => ({
  getAllWatchers: vi.fn(),
  getWatcherIcon: vi.fn(() => "mdi-update"),
}));

const mockWatchers = [
  {
    id: "docker.local",
    type: "docker",
    name: "local",
    configuration: { socket: "/var/run/docker.sock" },
  },
  {
    id: "containerd.remote",
    type: "containerd",
    name: "remote",
    configuration: { endpoint: "unix:///run/containerd.sock" },
  },
];

describe("ConfigurationWatchersView.vue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (watcherService.getAllWatchers as ReturnType<typeof vi.fn>).mockResolvedValue(mockWatchers);
  });

  it("passes watchers and metadata to ConfigurationResourceView", async () => {
    const wrapper = mount(ConfigurationWatchersView);
    await wrapper.setData({ watchers: mockWatchers });

    const resourceView = wrapper.findComponent(ConfigurationResourceView);
    expect(resourceView.exists()).toBe(true);
    expect(resourceView.props("title")).toBe("Watchers");
    expect(resourceView.props("resourceSingular")).toBe("watcher");
    expect(resourceView.props("resourcePlural")).toBe("watchers");
    expect(resourceView.props("headerIcon")).toBe("mdi-update");
    expect(resourceView.props("typeIcon")).toBe("mdi-radar");
    expect(resourceView.props("items")).toEqual(mockWatchers);
  });

  it("refreshes and sorts watchers when refresh event is emitted", async () => {
    const wrapper = mount(ConfigurationWatchersView);
    const resourceView = wrapper.findComponent(ConfigurationResourceView);

    resourceView.vm.$emit("refresh");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(watcherService.getAllWatchers).toHaveBeenCalledTimes(1);
    expect(wrapper.vm.watchers.map((w) => w.id)).toEqual([
      "containerd.remote",
      "docker.local",
    ]);
  });

  it("notifies on refresh failure", async () => {
    (watcherService.getAllWatchers as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("watchers error"),
    );
    const wrapper = mount(ConfigurationWatchersView);

    await wrapper.vm.refreshWatchers();

    expect(wrapper.vm.$eventBus.emit).toHaveBeenCalledWith(
      "notify",
      "Error when trying to load the watchers (watchers error)",
      "error",
    );
  });

  it("loads watchers in beforeRouteEnter", async () => {
    const next = vi.fn();
    await ConfigurationWatchersView.beforeRouteEnter?.({} as never, {} as never, next);

    expect(next).toHaveBeenCalledTimes(1);
    const vm = { watchers: [] };
    next.mock.calls[0][0](vm);
    expect(vm.watchers).toEqual(mockWatchers);
  });
});
