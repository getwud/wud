import { mount } from "@vue/test-utils";
import ConfigurationResourceView from "@/components/ConfigurationResourceView.vue";
import type { ConfigurationResourceItem } from "@/utils/configuration";

const DataTableStub = {
  name: "v-data-table",
  props: ["headers", "items", "itemValue", "itemsPerPage", "hover"],
  emits: ["click:row", "update:itemsPerPage"],
  template: `
    <div class="v-data-table">
      <table v-if="items && items.length > 0">
        <tbody>
          <tr
            v-for="(item, idx) in items"
            :key="item.id || idx"
            @click="$emit('click:row', $event, { item })"
          >
            <td class="col-type"><slot name="item.type" :item="item" /></td>
            <td class="col-name"><slot name="item.name" :item="item" /></td>
            <td class="col-config"><slot name="item.configuration" :item="item" /></td>
          </tr>
        </tbody>
      </table>
      <div v-else class="empty-slot">
        <slot name="no-data" />
      </div>
    </div>
  `,
};

const NavigationDrawerStub = {
  name: "v-navigation-drawer",
  props: ["modelValue", "location", "temporary", "width"],
  emits: ["update:modelValue"],
  template: `<div v-if="modelValue" class="v-navigation-drawer v-navigation-drawer--active"><slot /></div>`,
};

const mockItems: ConfigurationResourceItem[] = [
  {
    id: "basic.admin",
    type: "basic",
    name: "admin",
    configuration: { user: "admin" },
  },
  {
    id: "oidc.keycloak",
    type: "oidc",
    name: "keycloak",
    configuration: { issuer: "https://auth.example.com", clientid: "wud" },
  },
];

function mountView(
  props: Partial<InstanceType<typeof ConfigurationResourceView>["$props"]> = {},
  slots: Record<string, string> = {},
) {
  return mount(ConfigurationResourceView, {
    props: {
      title: "Authentications",
      resourceSingular: "authentication",
      resourcePlural: "authentications",
      headerIcon: "mdi-lock",
      typeIcon: "mdi-key-outline",
      items: mockItems,
      ...props,
    },
    slots,
    global: {
      stubs: {
        "v-data-table": DataTableStub,
        "v-navigation-drawer": NavigationDrawerStub,
      },
    },
  });
}

describe("ConfigurationResourceView.vue", () => {
  it("renders title, item count, search input, and table rows with configuration counts", () => {
    const wrapper = mountView();

    expect(wrapper.text()).toContain("Authentications");
    expect(wrapper.find(".v-chip").text()).toBe("2");
    expect(wrapper.find("input.v-text-field").attributes("placeholder")).toBe(
      "Search authentications...",
    );

    const rows = wrapper.findAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].find(".col-type").text()).toContain("basic");
    expect(rows[0].find(".col-name").text()).toBe("admin");
    expect(rows[0].find(".col-config").text()).toBe("1 param");
    expect(rows[1].find(".col-config").text()).toBe("2 params");
  });

  it("filters rows by name, type, and id via the search input", async () => {
    const wrapper = mountView();
    const input = wrapper.find("input.v-text-field");

    await input.setValue("keycloak");
    expect(wrapper.findAll("tbody tr")).toHaveLength(1);
    expect(wrapper.find("tbody tr .col-name").text()).toBe("keycloak");
    expect(wrapper.find(".v-chip").text()).toBe("1");

    await input.setValue("BASIC");
    expect(wrapper.findAll("tbody tr")).toHaveLength(1);
    expect(wrapper.find("tbody tr .col-name").text()).toBe("admin");

    await input.setValue("oidc.keycloak");
    expect(wrapper.findAll("tbody tr")).toHaveLength(1);

    await input.setValue("");
    expect(wrapper.findAll("tbody tr")).toHaveLength(2);
  });

  it("renders contextual empty states when no items or no search matches", async () => {
    const emptyWrapper = mountView({ items: [] });
    expect(emptyWrapper.text()).toContain("No authentications found");
    expect(emptyWrapper.text()).toContain("No authentications configured");

    const searchWrapper = mountView();
    await searchWrapper.find("input.v-text-field").setValue("nonexistent");
    expect(searchWrapper.text()).toContain("No authentications found");
    expect(searchWrapper.text()).toContain("Try clearing your search");
  });

  it("opens and closes the detail drawer on row click and close button click", async () => {
    const wrapper = mountView();
    expect(wrapper.find(".v-navigation-drawer--active").exists()).toBe(false);

    await wrapper.findAll("tbody tr")[0].trigger("click");
    const drawer = wrapper.find(".v-navigation-drawer--active");
    expect(drawer.exists()).toBe(true);
    expect(drawer.text()).toContain("admin");
    expect(drawer.text()).toContain("basic authentication details");
    expect(wrapper.emitted("update:selectedItem")?.[0]).toEqual([mockItems[0]]);

    const closeBtn = drawer.find('button[title="Close details"]');
    await closeBtn.trigger("click");
    expect(wrapper.find(".v-navigation-drawer--active").exists()).toBe(false);
  });

  it("emits refresh when the refresh button is clicked", async () => {
    const wrapper = mountView();
    const refreshBtn = wrapper.find('button[title="Refresh"]');
    await refreshBtn.trigger("click");
    expect(wrapper.emitted("refresh")).toHaveLength(1);
  });

  it("keeps selectedItem updated when items prop changes after refresh", async () => {
    const wrapper = mountView();
    await wrapper.findAll("tbody tr")[0].trigger("click");

    const updatedItem: ConfigurationResourceItem = {
      id: "basic.admin",
      type: "basic",
      name: "admin-updated",
      configuration: { user: "admin", hash: "abc" },
    };
    await wrapper.setProps({ items: [updatedItem, mockItems[1]] });

    expect(wrapper.find(".v-navigation-drawer--active").text()).toContain("admin-updated");
    const emitted = wrapper.emitted("update:selectedItem");
    expect(emitted?.[emitted.length - 1]).toEqual([updatedItem]);
  });

  it("supports custom typeColumnTitle, slots, and raw item unwrapping", async () => {
    const wrapper = mountView(
      {
        typeColumnTitle: "Provider",
        typeIcon: "",
      },
      {
        "type-icon": `<span class="custom-type-icon">type-icon</span>`,
        "drawer-icon": `<span class="custom-drawer-icon">drawer-icon</span>`,
        "drawer-header-actions": `<button class="custom-header-action">Test</button>`,
        "drawer-body-actions": `<button class="custom-body-action">Test this trigger</button>`,
        extra: `<div class="custom-extra">extra-dialog</div>`,
      },
    );

    const vm = wrapper.vm as InstanceType<typeof ConfigurationResourceView>;
    expect(vm.headers[0].title).toBe("Provider");
    expect(vm.headers[0].value(mockItems[0])).toBe("basic");
    expect(vm.headers[1].value(mockItems[0])).toBe("admin");
    expect(vm.headers[2].value(mockItems[1])).toBe(2);
    expect(vm.headers[0].value({})).toBe("");
    expect(vm.headers[1].value({})).toBe("");
    expect(vm.headers[2].value({})).toBe(0);

    expect(wrapper.find(".custom-type-icon").exists()).toBe(true);
    expect(wrapper.find(".custom-extra").exists()).toBe(true);

    // Unwrap Vuetify { raw } wrapper via onRowClick
    vm.onRowClick({}, { item: { raw: mockItems[1] } });
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".custom-drawer-icon").exists()).toBe(true);
    expect(wrapper.find(".custom-header-action").text()).toBe("Test");
    expect(wrapper.find(".custom-body-action").text()).toBe("Test this trigger");

    // Ignore null row click
    vm.onRowClick({}, null);
    expect(vm.selectedItem).toEqual(mockItems[1]);
  });
});
