import { mount } from "@vue/test-utils";
import ConfigurationAuthenticationsView from "@/views/ConfigurationAuthenticationsView.vue";
import ConfigurationResourceView from "@/components/ConfigurationResourceView.vue";
import * as authService from "@/services/authentication";

vi.mock("@/services/authentication", () => ({
  getAllAuthentications: vi.fn(),
  getAuthenticationIcon: vi.fn(() => "mdi-lock"),
}));

const mockAuthentications = [
  {
    id: "oidc.keycloak",
    type: "oidc",
    name: "keycloak",
    configuration: { issuer: "https://auth.example.com" },
  },
  {
    id: "basic.admin",
    type: "basic",
    name: "admin",
    configuration: { user: "admin" },
  },
];

describe("ConfigurationAuthenticationsView.vue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (authService.getAllAuthentications as ReturnType<typeof vi.fn>).mockResolvedValue(
      mockAuthentications,
    );
  });

  it("passes authentications and metadata to ConfigurationResourceView", async () => {
    const wrapper = mount(ConfigurationAuthenticationsView);
    await wrapper.setData({ authentications: mockAuthentications });

    const resourceView = wrapper.findComponent(ConfigurationResourceView);
    expect(resourceView.exists()).toBe(true);
    expect(resourceView.props("title")).toBe("Authentications");
    expect(resourceView.props("resourceSingular")).toBe("authentication");
    expect(resourceView.props("resourcePlural")).toBe("authentications");
    expect(resourceView.props("headerIcon")).toBe("mdi-lock");
    expect(resourceView.props("typeIcon")).toBe("mdi-key-outline");
    expect(resourceView.props("items")).toEqual(mockAuthentications);
  });

  it("refreshes and sorts authentications when refresh event is emitted", async () => {
    const wrapper = mount(ConfigurationAuthenticationsView);
    const resourceView = wrapper.findComponent(ConfigurationResourceView);

    resourceView.vm.$emit("refresh");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(authService.getAllAuthentications).toHaveBeenCalledTimes(1);
    expect(wrapper.vm.authentications.map((a) => a.id)).toEqual([
      "basic.admin",
      "oidc.keycloak",
    ]);
  });

  it("notifies on refresh failure", async () => {
    (authService.getAllAuthentications as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("load failed"),
    );
    const wrapper = mount(ConfigurationAuthenticationsView);

    await wrapper.vm.refreshAuthentications();

    expect(wrapper.vm.$eventBus.emit).toHaveBeenCalledWith(
      "notify",
      "Error when trying to load the authentications (load failed)",
      "error",
    );
  });

  it("loads authentications in beforeRouteEnter", async () => {
    const next = vi.fn();
    await ConfigurationAuthenticationsView.beforeRouteEnter?.(
      {} as never,
      {} as never,
      next,
    );

    expect(next).toHaveBeenCalledTimes(1);
    const vm = { authentications: [] };
    next.mock.calls[0][0](vm);
    expect(vm.authentications).toEqual(mockAuthentications);
  });
});
