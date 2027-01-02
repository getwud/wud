import { mount } from "@vue/test-utils";
import ConfigurationTriggersView from "@/views/ConfigurationTriggersView.vue";
import ConfigurationResourceView from "@/components/ConfigurationResourceView.vue";
import { setCurrentUser } from "@/composables/useCurrentUser";
import * as triggerService from "@/services/trigger";
import * as authService from "@/services/auth";

vi.mock("@/services/trigger", () => ({
  getAllTriggers: vi.fn(),
  getTriggerIcon: vi.fn(() => "mdi-bell-ring"),
  getTriggerProviderIcon: vi.fn((provider: string) =>
    provider === "slack" ? "logos:slack-icon" : "mdi-bell-ring",
  ),
  runTrigger: vi.fn(),
}));

vi.mock("@/services/auth", () => ({
  getUser: vi.fn(),
}));

const mockTriggers = [
  {
    id: "smtp.mail",
    type: "smtp",
    name: "mail",
    icon: "mdi:email-fast-outline",
    supportsSimulation: true,
    configuration: { host: "smtp.example.com" },
  },
  {
    id: "slack.team",
    type: "slack",
    name: "team",
    icon: "logos:slack-icon",
    supportsSimulation: true,
    configuration: { channel: "#general" },
  },
  {
    id: "docker.local",
    type: "docker",
    name: "local",
    icon: "logos:docker-icon",
    supportsSimulation: false,
    configuration: { prune: false },
  },
];

describe("ConfigurationTriggersView.vue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (triggerService.getAllTriggers as ReturnType<typeof vi.fn>).mockResolvedValue(mockTriggers);
    (authService.getUser as ReturnType<typeof vi.fn>).mockResolvedValue({
      username: "admin",
      role: "admin",
    });
  });

  it("passes triggers to ConfigurationResourceView and opens drawer on row click", async () => {
    const wrapper = mount(ConfigurationTriggersView);
    await wrapper.setData({ triggers: mockTriggers });

    const resourceView = wrapper.findComponent(ConfigurationResourceView);
    expect(resourceView.exists()).toBe(true);
    expect(resourceView.props("title")).toBe("Triggers");
    expect(resourceView.props("items")).toEqual(mockTriggers);

    resourceView.vm.onRowClick({}, { item: mockTriggers[1] });
    await wrapper.vm.$nextTick();

    expect(wrapper.vm.selectedTrigger).toEqual(mockTriggers[1]);
    expect(wrapper.vm.canTestSelectedTrigger).toBe(true);
  });

  it("disables trigger testing for non-simulatable action triggers and read-only users", async () => {
    setCurrentUser({ id: "u1", username: "admin", role: "admin", provider: "local" });
    const wrapper = mount(ConfigurationTriggersView);
    await wrapper.setData({
      triggers: mockTriggers,
    });

    const resourceView = wrapper.findComponent(ConfigurationResourceView);

    // Action trigger (docker) cannot be tested even by admin
    resourceView.vm.onRowClick({}, { item: mockTriggers[2] });
    await wrapper.vm.$nextTick();
    expect(wrapper.vm.selectedTrigger?.id).toBe("docker.local");
    expect(wrapper.vm.canTestSelectedTrigger).toBe(false);
    expect(wrapper.findComponent({ name: "TriggerTestDialog" }).exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Test this trigger");

    // Notification trigger (slack) can be tested by admin
    resourceView.vm.onRowClick({}, { item: mockTriggers[1] });
    await wrapper.vm.$nextTick();
    expect(wrapper.vm.canTestSelectedTrigger).toBe(true);
    expect(wrapper.findComponent({ name: "TriggerTestDialog" }).exists()).toBe(true);
    expect(wrapper.text()).toContain("Test this trigger");

    // Read-only user cannot test notification trigger
    setCurrentUser({ id: "u2", username: "viewer", role: "ro", provider: "local" });
    await wrapper.vm.$nextTick();
    expect(wrapper.vm.canTestSelectedTrigger).toBe(false);
    expect(wrapper.findComponent({ name: "TriggerTestDialog" }).exists()).toBe(false);
  });

  it("refreshes and sorts triggers on refreshTriggers without redundant icon remapping", async () => {
    const wrapper = mount(ConfigurationTriggersView);

    await wrapper.vm.refreshTriggers();

    expect(triggerService.getAllTriggers).toHaveBeenCalledTimes(1);
    expect(wrapper.vm.triggers.map((t) => t.id)).toEqual([
      "docker.local",
      "slack.team",
      "smtp.mail",
    ]);
    expect(wrapper.vm.triggers[1].icon).toBe("logos:slack-icon");
  });

  it("notifies on refresh failure", async () => {
    (triggerService.getAllTriggers as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("triggers error"),
    );
    const wrapper = mount(ConfigurationTriggersView);

    await wrapper.vm.refreshTriggers();

    expect(wrapper.vm.$eventBus.emit).toHaveBeenCalledWith(
      "notify",
      "Error when trying to load the triggers (triggers error)",
      "error",
    );
  });

  it("loads and sorts triggers in beforeRouteEnter", async () => {
    const next = vi.fn();
    await ConfigurationTriggersView.beforeRouteEnter?.({} as never, {} as never, next);

    expect(next).toHaveBeenCalledTimes(1);
    const vm: { triggers: Array<{ id?: string }> } = { triggers: [] };
    next.mock.calls[0][0](vm);
    expect(vm.triggers.map((t) => t.id)).toEqual([
      "docker.local",
      "slack.team",
      "smtp.mail",
    ]);
  });
});
