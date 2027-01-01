import { mount } from "@vue/test-utils";
import ConfigurationRegistriesView from "@/views/ConfigurationRegistriesView.vue";
import ConfigurationResourceView from "@/components/ConfigurationResourceView.vue";
import * as registryService from "@/services/registry";

vi.mock("@/services/registry", () => ({
  getAllRegistries: vi.fn(),
  getRegistryIcon: vi.fn(() => "mdi-database-search"),
  getRegistryProviderIcon: vi.fn(() => "si-docker"),
}));

const mockRegistries = [
  {
    id: "hub.docker",
    type: "hub",
    name: "docker",
    configuration: { url: "https://hub.docker.com" },
  },
  {
    id: "ghcr.github",
    type: "ghcr",
    name: "github",
    configuration: { token: "secret" },
  },
];

describe("ConfigurationRegistriesView.vue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (registryService.getAllRegistries as ReturnType<typeof vi.fn>).mockResolvedValue(
      mockRegistries,
    );
  });

  it("passes registries and Provider column title to ConfigurationResourceView", async () => {
    const wrapper = mount(ConfigurationRegistriesView);
    await wrapper.setData({ registries: mockRegistries });

    const resourceView = wrapper.findComponent(ConfigurationResourceView);
    expect(resourceView.exists()).toBe(true);
    expect(resourceView.props("title")).toBe("Registries");
    expect(resourceView.props("typeColumnTitle")).toBe("Provider");
    expect(resourceView.props("headerIcon")).toBe("mdi-database-search");
    expect(resourceView.props("items")).toEqual(mockRegistries);
  });

  it("maps custom icon from configuration.icon and sorts on refreshRegistries", async () => {
    const customRegistries = [
      {
        id: "hub.docker",
        type: "hub",
        name: "docker",
        configuration: { url: "https://hub.docker.com" },
      },
      {
        id: "custom.myreg",
        type: "custom",
        name: "myreg",
        configuration: { url: "http://localhost:5000", icon: "mdi:server" },
      },
    ];
    (registryService.getAllRegistries as ReturnType<typeof vi.fn>).mockResolvedValue(
      customRegistries,
    );

    const wrapper = mount(ConfigurationRegistriesView);
    await wrapper.vm.refreshRegistries();

    expect(registryService.getAllRegistries).toHaveBeenCalledTimes(1);
    expect(wrapper.vm.registries.map((r) => r.id)).toEqual(["custom.myreg", "hub.docker"]);
    expect(wrapper.vm.registries[0].icon).toBe("mdi:server");
    expect(wrapper.vm.registries[1].icon).toBe("si-docker");
  });

  it("notifies on refresh failure", async () => {
    (registryService.getAllRegistries as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("registries error"),
    );
    const wrapper = mount(ConfigurationRegistriesView);

    await wrapper.vm.refreshRegistries();

    expect(wrapper.vm.$eventBus.emit).toHaveBeenCalledWith(
      "notify",
      "Error when trying to load the registries (registries error)",
      "error",
    );
  });

  it("loads and enriches registries in beforeRouteEnter", async () => {
    const next = vi.fn();
    await ConfigurationRegistriesView.beforeRouteEnter?.({} as never, {} as never, next);

    expect(next).toHaveBeenCalledTimes(1);
    const vm: { registries: Array<{ id?: string; icon?: string }> } = { registries: [] };
    next.mock.calls[0][0](vm);
    expect(vm.registries.map((r) => r.id)).toEqual(["ghcr.github", "hub.docker"]);
    expect(vm.registries[0].icon).toBe("si-docker");
  });
});
