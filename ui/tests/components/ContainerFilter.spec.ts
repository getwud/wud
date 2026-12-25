import { mount } from '@vue/test-utils';
import ContainerFilter from '@/components/ContainerFilter.vue';
import { refreshAllContainers } from '@/services/container';

const mockProps = {
  registries: ['hub', 'ghcr'],
  registrySelectedInit: '',
  watchers: ['local', 'docker'],
  watcherSelectedInit: '',
  updateKinds: ['major', 'minor', 'patch'],
  updateKindSelectedInit: [],
  updateAvailable: false,
  oldestFirst: false,
  groupLabels: ['app', 'env', 'version'],
  groupByLabel: ''
};

// Mock the container service
vi.mock('@/services/container', () => ({
  refreshAllContainers: vi.fn(() => Promise.resolve([]))
}));

describe('ContainerFilter', () => {
  let wrapper;

  beforeEach(() => {
    wrapper = mount(ContainerFilter, {
      props: mockProps,
      attachTo: document.body,
    });
  });

  afterEach(() => {
    wrapper.unmount();
  });

  it('renders all filter components', () => {
    expect(wrapper.exists()).toBe(true);
  });

  it('collapses phone filters without clearing them and keeps the watch action visible', async () => {
    await wrapper.setProps({ compact: true });
    expect(wrapper.get('.compact-toolbar .toolbar-title').text()).toBe('Containers');
    const toggle = wrapper.get('button[aria-expanded]');
    const controls = toggle.attributes('aria-controls').split(' ');
    const fields = wrapper.get(`[id="${controls[1]}"]`);
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect(fields.isVisible()).toBe(false);
    expect(wrapper.text()).toContain('Watch now');

    await toggle.trigger('click');
    expect(toggle.attributes('aria-expanded')).toBe('true');
    expect(fields.isVisible()).toBe(true);
    await wrapper.setProps({ searchQueryInit: 'web' });
    await toggle.trigger('click');
    expect(toggle.text()).toContain('active');
    expect(fields.isVisible()).toBe(false);
    expect(wrapper.vm.searchQuery).toBe('web');

    await wrapper.setProps({ compact: false });
    expect(wrapper.find('.compact-toolbar').exists()).toBe(false);
    expect(wrapper.find('button[aria-expanded]').exists()).toBe(false);
    expect(fields.isVisible()).toBe(true);
  });

  it('renders a compact-only badge with the current count and pressed state', async () => {
    const selector = 'button.updates-badge';

    await wrapper.setProps({ updateCount: 0 });
    expect(wrapper.find(selector).exists()).toBe(false);

    await wrapper.setProps({ compact: true });
    const badge = wrapper.get(selector);
    expect(badge.text()).toBe('0 updates');
    expect(badge.attributes('aria-pressed')).toBe('false');

    await wrapper.setProps({ updateCount: 1, updateAvailable: true });
    expect(badge.text()).toBe('1 update');
    expect(badge.attributes('aria-pressed')).toBe('true');
    expect(wrapper.get('button[aria-expanded]').text()).toContain('active');

    await wrapper.setProps({ updateCount: 4, updateAvailable: false });
    expect(badge.text()).toBe('4 updates');
    expect(badge.attributes('aria-pressed')).toBe('false');
  });

  it('uses the existing update-available event without changing the other filters', async () => {
    await wrapper.setProps({ compact: true, updateCount: 4, searchQueryInit: 'web' });
    const badge = wrapper.get('button.updates-badge');

    await badge.trigger('click');
    expect(wrapper.emitted('update-available-changed')).toEqual([[]]);
    expect(wrapper.vm.searchQuery).toBe('web');
    expect(wrapper.emitted('reset-filters')).toBeUndefined();

    await wrapper.setProps({ updateAvailable: true });
    await badge.trigger('click');
    expect(wrapper.emitted('update-available-changed')).toEqual([[], []]);
  });

  it('emits registry-changed event when registry selection changes', async () => {
    wrapper.vm.registrySelected = 'hub';
    await wrapper.vm.emitRegistryChanged();
    
    expect(wrapper.emitted('registry-changed')).toBeTruthy();
    expect(wrapper.emitted('registry-changed')[0]).toEqual(['hub']);
  });

  it('emits watcher-changed event when watcher selection changes', async () => {
    wrapper.vm.watcherSelected = 'docker';
    await wrapper.vm.emitWatcherChanged();
    
    expect(wrapper.emitted('watcher-changed')).toBeTruthy();
    expect(wrapper.emitted('watcher-changed')[0]).toEqual(['docker']);
  });

  it('emits update-kind-changed event when update kind selection changes', async () => {
    wrapper.vm.updateKindSelected = ['major', 'patch'];
    await wrapper.vm.emitUpdateKindChanged();
    
    expect(wrapper.emitted('update-kind-changed')).toBeTruthy();
    expect(wrapper.emitted('update-kind-changed')[0]).toEqual([['major', 'patch']]);
  });

  it('emits an empty array when the update kind selection is cleared', async () => {
    wrapper.vm.updateKindSelected = null;
    await wrapper.vm.emitUpdateKindChanged();

    expect(wrapper.emitted('update-kind-changed')[0]).toEqual([[]]);
  });

  it('has active filters only when at least one update kind is selected', () => {
    wrapper.vm.updateKindSelected = [];
    expect(wrapper.vm.hasActiveFilters).toBe(false);

    wrapper.vm.updateKindSelected = ['minor', 'patch'];
    expect(wrapper.vm.hasActiveFilters).toBe(true);
  });

  it('emits group-by-label-changed event when group by label changes', async () => {
    await wrapper.vm.emitGroupByLabelChanged('app');
    
    expect(wrapper.emitted('group-by-label-changed')).toBeTruthy();
    expect(wrapper.emitted('group-by-label-changed')[0]).toEqual(['app']);
  });

  it('emits update-available-changed event when update available toggle changes', async () => {
    await wrapper.vm.emitUpdateAvailableChanged();
    
    expect(wrapper.emitted('update-available-changed')).toBeTruthy();
  });

  it('emits oldest-first-changed event when oldest first toggle changes', async () => {
    await wrapper.vm.emitOldestFirstChanged();
    
    expect(wrapper.emitted('oldest-first-changed')).toBeTruthy();
  });

  it('handles refresh all containers action', async () => {
    (refreshAllContainers as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 'test' }]);

    await wrapper.vm.refreshAllContainers();

    expect(refreshAllContainers).toHaveBeenCalled();
    // expect(wrapper.emitted('refresh-all-containers')).toBeTruthy(); // We no longer emit this
  });

  it('handles refresh error gracefully', async () => {
    vi.useFakeTimers();
    (refreshAllContainers as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network error'));

    await wrapper.vm.refreshAllContainers();

    vi.runAllTimers();
    expect(wrapper.vm.isRefreshing).toBe(false);
    vi.useRealTimers();
  });

  it('updates local state when props change', async () => {
    await wrapper.setProps({
      registrySelectedInit: 'ghcr',
      watcherSelectedInit: 'docker',
      updateAvailable: true,
      oldestFirst: true,
      groupByLabel: 'app'
    });

    await wrapper.vm.$nextTick();
    
    expect(wrapper.vm.registrySelected).toBe('ghcr');
    expect(wrapper.vm.watcherSelected).toBe('docker');
    expect(wrapper.vm.updateAvailableLocal).toBe(true);
    expect(wrapper.vm.oldestFirstLocal).toBe(true);
    expect(wrapper.vm.groupByLabelLocal).toBe('app');
  });

  it('handles null values in emit functions', async () => {
    await wrapper.vm.emitRegistryChanged();
    expect(wrapper.emitted('registry-changed')[0]).toEqual(['']);

    await wrapper.vm.emitGroupByLabelChanged(null);
    expect(wrapper.emitted('group-by-label-changed')[0]).toEqual(['']);
  });

  it('computes hasActiveFilters correctly', async () => {
    expect(wrapper.vm.hasActiveFilters).toBe(false);

    wrapper.vm.registrySelected = 'hub';
    expect(wrapper.vm.hasActiveFilters).toBe(true);

    wrapper.vm.registrySelected = '';
    wrapper.vm.updateAvailableLocal = true;
    expect(wrapper.vm.hasActiveFilters).toBe(true);
  });

  it('resets all filters on resetFilters', async () => {
    wrapper.vm.registrySelected = 'hub';
    wrapper.vm.watcherSelected = 'local';
    wrapper.vm.updateKindSelected = ['minor'];
    wrapper.vm.groupByLabelLocal = 'app';
    wrapper.vm.updateAvailableLocal = true;
    wrapper.vm.oldestFirstLocal = true;

    await wrapper.vm.resetFilters();

    expect(wrapper.vm.registrySelected).toBe('');
    expect(wrapper.vm.watcherSelected).toBe('');
    expect(wrapper.vm.updateKindSelected).toEqual([]);
    expect(wrapper.vm.groupByLabelLocal).toBe('');
    expect(wrapper.vm.updateAvailableLocal).toBe(false);
    expect(wrapper.vm.oldestFirstLocal).toBe(false);
    expect(wrapper.emitted('reset-filters')).toBeTruthy();
    expect(wrapper.emitted('registry-changed')).toBeTruthy();
  });
});