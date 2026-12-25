import { defineComponent } from "vue";
import { mount } from "@vue/test-utils";
import {
  ensureServerConfig,
  isValidItemsPerPage,
  resetItemsPerPageState,
  setCurrentUser,
  setServerConfig,
  useItemsPerPage,
  VALID_ITEMS_PER_PAGE,
} from "@/composables/useItemsPerPage";
import { updatePreferences } from "@/services/profile";
import { getServer } from "@/services/server";

vi.mock("@/services/profile", () => ({
  updatePreferences: vi.fn(),
}));

vi.mock("@/services/server", () => ({
  getServer: vi.fn(),
}));

function mountComposable(globalServerConfig?: any) {
  let result!: ReturnType<typeof useItemsPerPage>;
  const Host = defineComponent({
    setup() {
      result = useItemsPerPage();
      return result;
    },
    template: "<div />",
  });

  const wrapper = mount(Host, {
    global: globalServerConfig
      ? { config: { globalProperties: { $serverConfig: globalServerConfig } } }
      : undefined,
  });

  return { wrapper, ...result };
}

describe("useItemsPerPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetItemsPerPageState();
  });

  it("validates supported itemsPerPage values", () => {
    for (const value of VALID_ITEMS_PER_PAGE) {
      expect(isValidItemsPerPage(value)).toBe(true);
    }
    expect(isValidItemsPerPage(15)).toBe(false);
    expect(isValidItemsPerPage("all")).toBe(false);
    expect(isValidItemsPerPage(null)).toBe(false);
    expect(isValidItemsPerPage(undefined)).toBe(false);
  });

  it("defaults to 10 when neither user nor server config is set", () => {
    const { itemsPerPage } = mountComposable();
    expect(itemsPerPage.value).toBe(10);
  });

  it("uses server configuration when user preference is not set", () => {
    setServerConfig({ ui: { itemsperpage: 25 } });
    const { itemsPerPage } = mountComposable();
    expect(itemsPerPage.value).toBe(25);
  });

  it("supports -1 (All) from server configuration", () => {
    setServerConfig({ ui: { itemsperpage: -1 } });
    const { itemsPerPage } = mountComposable();
    expect(itemsPerPage.value).toBe(-1);
  });

  it("falls back to globalProperties.$serverConfig when shared serverConfig is null", () => {
    const { itemsPerPage } = mountComposable({ ui: { itemsperpage: 50 } });
    expect(itemsPerPage.value).toBe(50);
  });

  it("prioritizes user preference over server configuration", () => {
    setServerConfig({ ui: { itemsperpage: 25 } });
    setCurrentUser({
      id: "u1",
      username: "alice",
      role: "rw",
      provider: "local",
      preferences: { theme: "dark", itemsPerPage: 100 },
    });
    const { itemsPerPage } = mountComposable();
    expect(itemsPerPage.value).toBe(100);
  });

  it("falls back to server configuration if user preference is invalid", () => {
    setServerConfig({ ui: { itemsperpage: 50 } });
    setCurrentUser({
      id: "u1",
      username: "alice",
      role: "rw",
      provider: "local",
      preferences: { itemsPerPage: 15 as any },
    });
    const { itemsPerPage } = mountComposable();
    expect(itemsPerPage.value).toBe(50);
  });

  it("optimistically updates and persists via updatePreferences", async () => {
    setServerConfig({ ui: { itemsperpage: 10 } });
    setCurrentUser({
      id: "u1",
      username: "alice",
      role: "rw",
      provider: "local",
      preferences: { theme: "dark" },
    });
    (updatePreferences as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "u1",
      username: "alice",
      role: "rw",
      provider: "local",
      preferences: { theme: "dark", itemsPerPage: 50 },
    });

    const { itemsPerPage } = mountComposable();
    itemsPerPage.value = 50;

    expect(itemsPerPage.value).toBe(50);
    expect(updatePreferences).toHaveBeenCalledWith({ itemsPerPage: 50 });

    await Promise.resolve();
    await Promise.resolve();
    expect(itemsPerPage.value).toBe(50);
  });

  it("rolls back optimistic update if updatePreferences rejects", async () => {
    setServerConfig({ ui: { itemsperpage: 25 } });
    setCurrentUser({
      id: "u1",
      username: "alice",
      role: "rw",
      provider: "local",
      preferences: { theme: "dark", itemsPerPage: 25 },
    });
    (updatePreferences as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("Network error"),
    );

    const { itemsPerPage } = mountComposable();
    itemsPerPage.value = 100;
    expect(itemsPerPage.value).toBe(100);

    await Promise.resolve();
    await Promise.resolve();
    expect(itemsPerPage.value).toBe(25);
  });

  it("ignores invalid values on set without calling updatePreferences", () => {
    const { itemsPerPage } = mountComposable();
    itemsPerPage.value = 15 as any;
    expect(itemsPerPage.value).toBe(10);
    expect(updatePreferences).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent ensureServerConfig calls and caches config", async () => {
    (getServer as ReturnType<typeof vi.fn>).mockResolvedValue({
      configuration: { ui: { itemsperpage: 50 } },
    });

    const [c1, c2] = await Promise.all([
      ensureServerConfig(),
      ensureServerConfig(),
    ]);
    expect(getServer).toHaveBeenCalledTimes(1);
    expect(c1).toEqual({ ui: { itemsperpage: 50 } });
    expect(c2).toEqual({ ui: { itemsperpage: 50 } });

    const c3 = await ensureServerConfig();
    expect(getServer).toHaveBeenCalledTimes(1);
    expect(c3).toEqual({ ui: { itemsperpage: 50 } });
  });
});
