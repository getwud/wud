import { mount } from '@vue/test-utils';
import ConfigurationRegistriesView from '@/views/ConfigurationRegistriesView.vue';
import * as registryService from '@/services/registry';

vi.mock('@/services/registry', () => ({
  getAllRegistries: vi.fn(),
  getRegistryIcon: vi.fn(() => 'mdi-database-search'),
  getRegistryProviderIcon: vi.fn(() => 'si-docker'),
}));

const mockRegistries = [
  {
    id: 'hub.docker',
    type: 'hub',
    name: 'docker',
    configuration: { url: 'https://hub.docker.com' },
  },
  {
    id: 'ghcr.github',
    type: 'ghcr',
    name: 'github',
    configuration: { token: 'secret' },
  },
];

describe('ConfigurationRegistriesView.vue', () => {
  beforeEach(() => {
    (registryService.getAllRegistries as ReturnType<typeof vi.fn>).mockResolvedValue(mockRegistries);
  });

  it('renders table and handles search filtering', async () => {
    const wrapper = mount(ConfigurationRegistriesView);
    await wrapper.setData({ registries: mockRegistries });

    const vm = wrapper.vm as any;
    expect(vm.registriesFiltered).toHaveLength(2);

    vm.search = 'github';
    expect(vm.registriesFiltered).toHaveLength(1);
    expect(vm.registriesFiltered[0].name).toBe('github');

    vm.search = '';
    expect(vm.registriesFiltered).toHaveLength(2);
  });

  it('opens drawer on row click', async () => {
    const wrapper = mount(ConfigurationRegistriesView);
    await wrapper.setData({ registries: mockRegistries });

    const vm = wrapper.vm as any;
    expect(vm.drawerOpen).toBe(false);

    vm.onRowClick({}, { item: mockRegistries[0] });
    expect(vm.drawerOpen).toBe(true);
    expect(vm.selectedRegistry).toEqual(mockRegistries[0]);
  });

  it('refreshes registries on refreshRegistries', async () => {
    const wrapper = mount(ConfigurationRegistriesView);
    const vm = wrapper.vm as any;

    await vm.refreshRegistries();
    expect(registryService.getAllRegistries).toHaveBeenCalled();
  });

  it('maps custom icon from configuration.icon on refreshRegistries', async () => {
    const customRegistries = [
      {
        id: 'custom.myreg',
        type: 'custom',
        name: 'myreg',
        configuration: { url: 'http://localhost:5000', icon: 'mdi:server' },
      },
      {
        id: 'hub.docker',
        type: 'hub',
        name: 'docker',
        configuration: { url: 'https://hub.docker.com' },
      },
    ];
    (registryService.getAllRegistries as ReturnType<typeof vi.fn>).mockResolvedValue(customRegistries);

    const wrapper = mount(ConfigurationRegistriesView);
    const vm = wrapper.vm as any;

    await vm.refreshRegistries();

    expect(vm.registries).toHaveLength(2);
    const customReg = vm.registries.find((r: any) => r.id === 'custom.myreg');
    const defaultReg = vm.registries.find((r: any) => r.id === 'hub.docker');
    expect(customReg.icon).toBe('mdi:server');
    expect(defaultReg.icon).toBe('si-docker');
  });
});
