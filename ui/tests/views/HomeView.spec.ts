import { mount } from '@vue/test-utils';
import HomeView from '@/views/HomeView.vue';
import { setCurrentUser } from '@/composables/useCurrentUser';
import { getAllContainers } from '@/services/container';

// Mock services
vi.mock('@/services/container', () => ({
  getContainerIcon: vi.fn(() => 'mdi-docker'),
  getAllContainers: vi.fn(() => Promise.resolve([
    { id: 1, updateAvailable: true },
    { id: 2, updateAvailable: false, error: { message: 'HTTP 401 Unauthorized' } }
  ]))
}));
vi.mock('@/services/registry', () => ({
  getRegistryIcon: vi.fn(() => 'mdi-database'),
  getAllRegistries: vi.fn(() => Promise.resolve([{}, {}, {}]))
}));
vi.mock('@/services/trigger', () => ({
  getTriggerIcon: vi.fn(() => 'mdi-bell'),
  getAllTriggers: vi.fn(() => Promise.resolve([{}]))
}));
vi.mock('@/services/watcher', () => ({
  getWatcherIcon: vi.fn(() => 'mdi-eye'),
  getAllWatchers: vi.fn(() => Promise.resolve([{}, {}]))
}));
vi.mock('@/services/auth', () => ({
  getUser: vi.fn(() => Promise.resolve({ username: 'admin', role: 'admin' }))
}));

describe('HomeView', () => {
  let wrapper;

  beforeEach(async () => {
    wrapper = mount(HomeView, {
      global: {
        stubs: {
          'v-btn': {
            template: '<button class="v-btn-stub" :data-to="to"><slot /></button>',
            props: ['to']
          }
        }
      }
    });
    
    // Simulate data loaded from beforeRouteEnter
    setCurrentUser({ id: 'u1', username: 'admin', role: 'admin', provider: 'local' });
    await wrapper.setData({
      containersCount: 2,
      containersToUpdateCount: 1,
      triggersCount: 1,
      watchersCount: 2,
      registriesCount: 3,
    });
  });

  afterEach(() => {
    if (wrapper) {
      wrapper.unmount();
    }
  });

  it('renders all status cards', () => {
    const cards = wrapper.findAll('.home-card');
    expect(cards).toHaveLength(4);
    expect(cards.map(card => card.get('.metric').text())).toEqual([
      expect.stringMatching(/2\s*Containers/),
      expect.stringMatching(/1\s*Triggers/),
      expect.stringMatching(/2\s*Watchers/),
      expect.stringMatching(/3\s*Registries/),
    ]);
  });

  it('displays correct counts', () => {
    expect(wrapper.text()).toContain('2 containers');
    expect(wrapper.text()).toContain('1 triggers');
    expect(wrapper.text()).toContain('2 watchers');
    expect(wrapper.text()).toContain('3 registries');
  });

  it('displays update warning when updates are available', () => {
    expect(wrapper.text()).toContain('1 updates available');
    const updateBtn = wrapper.findAll('.v-btn-stub').find(w => w.text().includes('updates available'));
    expect(updateBtn.attributes('style')).not.toContain('pointer-events: none');
  });

  it('displays success message when no updates are available', async () => {
    await wrapper.setData({
      containersToUpdateCount: 0
    });
    expect(wrapper.text()).toContain('all containers are up-to-date');
    const updateBtn = wrapper.findAll('.v-btn-stub').find(w => w.text().includes('up-to-date'));
    expect(updateBtn.attributes('style')).toContain('pointer-events: none');
  });
  
  it('does not claim everything is healthy when containers could not be checked', async () => {
    await wrapper.setData({ containersToUpdateCount: 0, containersInErrorCount: 2 });
    expect(wrapper.text()).toContain('2 containers could not be checked for updates');
    expect(wrapper.text()).toContain('2 checks failed');
    expect(wrapper.text()).not.toContain('up-to-date');
    expect(wrapper.text()).not.toContain('Infrastructure Healthy');

    await wrapper.setData({ containersInErrorCount: 1 });
    expect(wrapper.text()).toContain('1 container could not be checked for updates');
    expect(wrapper.text()).toContain('1 check failed');
  });

  it('shows failed checks along with available updates', async () => {
    await wrapper.setData({ containersToUpdateCount: 1, containersInErrorCount: 2 });
    expect(wrapper.get('.hero-banner').text()).toContain('1 update available for your containers');
    expect(wrapper.get('.hero-banner').text()).toContain('2 containers could not be checked for updates');
    expect(wrapper.text()).toContain('1 updates available');
  });

  it('navigates to correct routes for admin', () => {
      // Find all v-btn stubs
      const links = wrapper.findAll('.v-btn-stub');
      
      const paths = links.map(w => w.attributes('data-to')).filter(Boolean);
      
      expect(paths).toContain('/containers');
      expect(paths).toContain('/containers?update-available=true');
      expect(paths).toContain('/configuration/triggers');
      expect(paths).toContain('/configuration/watchers');
      expect(paths).toContain('/configuration/registries');
  });

  it('hides configuration route links for non-admin users while keeping counts', async () => {
      setCurrentUser({ id: 'u2', username: 'viewer', role: 'ro', provider: 'local' });
      await wrapper.vm.$nextTick();
      const links = wrapper.findAll('.v-btn-stub');
      const paths = links.map(w => w.attributes('data-to')).filter(Boolean);

      expect(paths).toContain('/containers');
      expect(paths).not.toContain('/configuration/triggers');
      expect(paths).not.toContain('/configuration/watchers');
      expect(paths).not.toContain('/configuration/registries');
      expect(wrapper.text()).toContain('1 triggers');
      expect(wrapper.text()).toContain('2 watchers');
      expect(wrapper.text()).toContain('3 registries');
  });
});

// Separate test block for the route hook logic if needed
describe('HomeView Route Hook', () => {
    it('fetches data on beforeRouteEnter', async () => {
        const next = vi.fn();
        const from = {};
        const to = {};
        
        await HomeView.beforeRouteEnter.call(HomeView, to, from, next);
        
        // Check if next was called with a callback
        expect(next).toHaveBeenCalledWith(expect.any(Function));
        
        // Simulate the callback execution
        const vm = {
            containersCount: 0,
            triggersCount: 0,
            watchersCount: 0,
            registriesCount: 0,
            containersToUpdateCount: 0,
            containersInErrorCount: 0
        };
        const callback = next.mock.calls[0][0];
        callback(vm);
        
        expect(vm.containersCount).toBe(2);
        expect(vm.registriesCount).toBe(3);
        expect(vm.containersToUpdateCount).toBe(1);
        expect(vm.containersInErrorCount).toBe(1);
    });

    it('notifies via $eventBus when loading dashboard data fails', async () => {
        (getAllContainers as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Network error'));
        const next = vi.fn();

        await HomeView.beforeRouteEnter.call(HomeView, {}, {}, next);

        expect(next).toHaveBeenCalledWith(expect.any(Function));
        const vm = {
            $eventBus: {
                emit: vi.fn(),
            },
        };
        const callback = next.mock.calls[0][0];
        callback(vm);

        expect(vm.$eventBus.emit).toHaveBeenCalledWith(
            'notify',
            'Error when loading dashboard data (Network error)',
            'error',
        );
    });
});