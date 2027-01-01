import { ref } from 'vue';
import { mount } from '@vue/test-utils';
import ContainersView from '@/views/ContainersView.vue';
import { eventService } from '@/services/event';
import {
  resetItemsPerPageState,
  setCurrentUser,
  setServerConfig,
} from '@/composables/useItemsPerPage';
import { updatePreferences } from '@/services/profile';
import {
  getAllContainers,
  deleteContainer,
  snoozeContainer,
  unsnoozeContainer,
} from '@/services/container';

vi.mock('@/services/profile', () => ({
  updatePreferences: vi.fn(() => Promise.resolve(null)),
}));

// Mock the container service
vi.mock('@/services/container', () => ({
  getAllContainers: vi.fn(),
  deleteContainer: vi.fn(),
  snoozeContainer: vi.fn(),
  unsnoozeContainer: vi.fn(),
}));

const mockContainers = [
  {
    id: '1',
    displayName: 'Container 1',
    watcher: 'local',
    image: { registry: { name: 'hub' }, created: '2023-01-01T00:00:00Z' },
    updateAvailable: true,
    updateKind: { semverDiff: 'minor' },
    labels: { app: 'web', env: 'prod' },
    stack: 'monitoring'
  },
  {
    id: '2',
    displayName: 'Container 2',
    watcher: 'docker',
    image: { registry: { name: 'ghcr' }, created: '2023-01-02T00:00:00Z' },
    updateAvailable: false,
    labels: { app: 'api', env: 'dev' },
    stack: 'web'
  }
];

describe('ContainersView', () => {
  let wrapper;
  const mainRect = ref({ left: 56 });

  beforeEach(() => {
    vi.clearAllMocks();
    resetItemsPerPageState();
    (getAllContainers as ReturnType<typeof vi.fn>).mockResolvedValue(mockContainers);

    wrapper = mount(ContainersView, {
      global: {
        provide: { [Symbol.for('vuetify:layout')]: { mainRect } },
        stubs: {
          'container-filter': true,
          'v-navigation-drawer': { name: 'VNavigationDrawer', props: ['width'], template: '<div><slot /></div>' },
          'container-item': true,
          'v-data-table': {
            name: 'VDataTable',
            props: ['items', 'mobile'],
            template: '<div><slot v-if="!items.length" name="no-data" /></div>',
          }
        }
      }
    });
    wrapper.vm.onRefreshAllContainers(mockContainers);
  });

  afterEach(() => {
    wrapper.unmount();
  });

  it('renders container filter and container items', () => {
    expect(wrapper.vm.containers).toHaveLength(2);
    expect(wrapper.vm.containersFiltered).toHaveLength(2);
  });

  it('keeps desktop columns and uses compact summary columns on phones', async () => {
    expect(wrapper.vm.headers.map(({ key }) => key)).toEqual([
      'watcher', 'registry', 'stack', 'displayName', 'currentVersion', 'update', 'actions',
    ]);

    const desktopWidth = window.innerWidth;
    try {
      window.innerWidth = 375;
      window.dispatchEvent(new Event('resize'));
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.headers.map(({ key }) => key)).toEqual([
        'data-table-select', 'displayName', 'actions',
      ]);

      expect(wrapper.vm.headers.find(({ key }) => key === 'displayName').cellProps.class).toBe('compact-summary-cell');

      await wrapper.setData({ groupByLabel: 'app', currentUser: { role: 'ro' } });
      expect(wrapper.vm.headers.map(({ key }) => key)).toEqual([
        'data-table-group', 'displayName', 'actions',
      ]);
    } finally {
      window.innerWidth = desktopWidth;
      window.dispatchEvent(new Event('resize'));
    }
  });

  it('fits the detail drawer beside the phone rail and retains tablet and desktop widths', async () => {
    const originalWidth = window.innerWidth;
    try {
      for (const [width, drawerWidth] of [[320, 264], [390, 334], [599, 543], [600, 600], [639, 639], [768, 640], [1440, 640]]) {
        window.innerWidth = width;
        window.dispatchEvent(new Event('resize'));
        await wrapper.vm.$nextTick();
        expect(wrapper.findComponent({ name: 'VDataTable' }).props('mobile')).toBe(false);
        expect(wrapper.findComponent({ name: 'VNavigationDrawer' }).props('width')).toBe(drawerWidth);
      }
    } finally {
      window.innerWidth = originalWidth;
      window.dispatchEvent(new Event('resize'));
    }
  });

  it('counts updates independently of the active filters', async () => {
    await wrapper.setData({ watcherSelected: 'docker' });
    expect(wrapper.vm.containersFiltered).toHaveLength(1);
    expect(wrapper.vm.updateCount).toBe(1);
  });

  it('shows status for compact rows without an available update', () => {
    expect(wrapper.vm.getCompactStatus({ updateAvailable: true })).toBeUndefined();
    expect(wrapper.vm.getCompactStatus({})).toEqual({ label: 'Up to date' });
    expect(wrapper.vm.getCompactStatus({ isCoolingDown: true })).toEqual({ label: 'Cooling down', color: 'info' });
    expect(wrapper.vm.getCompactStatus({ snoozedVersion: '1.2.3' })).toEqual({ label: 'Snoozed (1.2.3)', color: 'warning' });
    expect(wrapper.vm.getCompactStatus({ isSnoozed: true, snoozedVersion: ' ' })).toEqual({ label: 'Snoozed', color: 'warning' });
  });

  it('does not report a container as up to date when its check failed', () => {
    const error = { message: 'HTTP 401 Unauthorized' };
    expect(wrapper.vm.getCompactStatus({ error })).toBeUndefined();
    expect(wrapper.vm.getCompactStatus({ error, isCoolingDown: true })).toEqual({ label: 'Cooling down', color: 'info' });
    expect(wrapper.vm.getCompactStatus({ error, snoozedVersion: '1.2.3' })).toEqual({ label: 'Snoozed (1.2.3)', color: 'warning' });
  });

  it('opens the error tab when the check failed and no update is known', () => {
    const error = { message: 'HTTP 401 Unauthorized' };
    const result = { tag: '1.0.0' };
    wrapper.vm.openContainerDrawer({ id: '1', result, error, updateAvailable: false });
    expect(wrapper.vm.drawerTab).toBe('error');
    wrapper.vm.openContainerDrawer({ id: '1', result, error, updateAvailable: true });
    expect(wrapper.vm.drawerTab).toBe('update');
    wrapper.vm.openContainerDrawer({ id: '1', result, updateAvailable: false });
    expect(wrapper.vm.drawerTab).toBe('update');
  });

  describe('update column', () => {
    const renderUpdateCell = (container) => {
      const cell = mount(ContainersView, {
        global: {
          provide: { [Symbol.for('vuetify:layout')]: { mainRect } },
          stubs: {
            'container-filter': true,
            'v-navigation-drawer': true,
            'v-tooltip': { template: '<div><slot name="activator" :props="{}" /><slot /></div>' },
            'v-data-table': {
              props: ['items'],
              template: '<div><div v-for="item in items" :key="item.id" class="update-cell"><slot name="item.update" :item="item" /></div></div>',
            },
          },
        },
      });
      cell.vm.onRefreshAllContainers([{ ...mockContainers[1], ...container }]);
      return cell;
    };

    it.each([
      ['no update', {}, undefined],
      ['an available update', { updateAvailable: true, updateKind: { kind: 'tag', remoteValue: '2.0.0' }, result: { tag: '2.0.0' } }, '2.0.0'],
      ['a snoozed update', { isSnoozed: true, snoozedVersion: '2.0.0' }, 'Snoozed (2.0.0)'],
      ['a cooling down update', { isCoolingDown: true }, 'Cooling down'],
    ])('shows a failed check with %s', async (_, container, status) => {
      const cell = renderUpdateCell({ ...container, error: { message: 'HTTP 401 Unauthorized' } });
      await cell.vm.$nextTick();
      const text = cell.get('.update-cell').text();
      expect(text).toContain('Check failed');
      expect(text).toContain('HTTP 401 Unauthorized');
      expect(text).not.toContain('Up to date');
      if (status) expect(text).toContain(status);
      cell.unmount();
    });

    it('shows a container without error as up to date', async () => {
      const cell = renderUpdateCell({});
      await cell.vm.$nextTick();
      expect(cell.get('.update-cell').text()).toBe('Up to date');
      cell.unmount();
    });
  });

  it('computes registries correctly', () => {
    expect(wrapper.vm.registries).toEqual(['ghcr', 'hub']);
  });

  it('computes watchers correctly', () => {
    expect(wrapper.vm.watchers).toEqual(['docker', 'local']);
  });

  it('computes update kinds correctly', () => {
    expect(Array.isArray(wrapper.vm.updateKinds)).toBe(true);
  });

  it('computes update kinds correctly including digest and semverDiff', async () => {
    wrapper.vm.containers = [
      {
        id: '1',
        updateAvailable: true,
        updateKind: { kind: 'tag', semverDiff: 'minor' },
      },
      {
        id: '2',
        updateAvailable: true,
        updateKind: { kind: 'tag', semverDiff: 'major' },
      },
      {
        id: '3',
        updateAvailable: true,
        updateKind: { kind: 'digest' },
      },
      {
        id: '4',
        updateAvailable: false,
        updateKind: { kind: 'tag', semverDiff: 'patch' },
      },
    ];
    await wrapper.vm.$nextTick();

    expect(wrapper.vm.updateKinds).toEqual(['digest', 'major', 'minor']);
  });

  it('filters containers by update kind when updateKindSelected is digest', async () => {
    wrapper.vm.containers = [
      {
        id: '1',
        displayName: 'Digest Container',
        updateAvailable: true,
        updateKind: { kind: 'digest' },
      },
      {
        id: '2',
        displayName: 'Tag Container',
        updateAvailable: true,
        updateKind: { kind: 'tag', semverDiff: 'minor' },
      },
      {
        id: '3',
        displayName: 'Up to date Container',
        updateAvailable: false,
      },
    ];
    wrapper.vm.updateKindSelected = ['digest'];
    await wrapper.vm.$nextTick();

    const filtered = wrapper.vm.containersFiltered;
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('1');
  });

  it('filters containers by update kind when updateKindSelected is a semverDiff', async () => {
    wrapper.vm.containers = [
      {
        id: '1',
        displayName: 'Digest Container',
        updateAvailable: true,
        updateKind: { kind: 'digest' },
      },
      {
        id: '2',
        displayName: 'Minor Tag Container',
        updateAvailable: true,
        updateKind: { kind: 'tag', semverDiff: 'minor' },
      },
    ];
    wrapper.vm.updateKindSelected = ['minor'];
    await wrapper.vm.$nextTick();

    const filtered = wrapper.vm.containersFiltered;
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('2');
  });

  it('filters containers by update kind when updateKindSelected is rebuild for digest update', async () => {
    wrapper.vm.containers = [
      {
        id: '1',
        displayName: 'Rebuild Digest Container',
        updateAvailable: true,
        updateKind: { kind: 'digest', semverDiff: 'rebuild' },
      },
      {
        id: '2',
        displayName: 'Minor Tag Container',
        updateAvailable: true,
        updateKind: { kind: 'tag', semverDiff: 'minor' },
      },
    ];
    wrapper.vm.updateKindSelected = ['rebuild'];
    await wrapper.vm.$nextTick();

    const filtered = wrapper.vm.containersFiltered;
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('1');
    expect(wrapper.vm.getNewVersionClass(filtered[0])).toBe('info');
  });

  it('filters containers by several update kinds at once', async () => {
    wrapper.vm.containers = [
      { id: '1', updateAvailable: true, updateKind: { kind: 'tag', semverDiff: 'major' } },
      { id: '2', updateAvailable: true, updateKind: { kind: 'tag', semverDiff: 'minor' } },
      { id: '3', updateAvailable: true, updateKind: { kind: 'tag', semverDiff: 'patch' } },
      { id: '4', updateAvailable: true, updateKind: { kind: 'digest' } },
    ];
    wrapper.vm.updateKindSelected = ['minor', 'patch'];
    await wrapper.vm.$nextTick();

    expect(wrapper.vm.containersFiltered.map((c) => c.id).sort()).toEqual(['2', '3']);
  });

  it('filters containers by digest and semver update kinds combined', async () => {
    wrapper.vm.containers = [
      { id: '1', updateAvailable: true, updateKind: { kind: 'tag', semverDiff: 'major' } },
      { id: '2', updateAvailable: true, updateKind: { kind: 'tag', semverDiff: 'minor' } },
      { id: '3', updateAvailable: true, updateKind: { kind: 'digest' } },
    ];
    wrapper.vm.updateKindSelected = ['digest', 'major'];
    await wrapper.vm.$nextTick();

    expect(wrapper.vm.containersFiltered.map((c) => c.id).sort()).toEqual(['1', '3']);
  });

  it('writes selected update kinds to the query as a comma-separated list', () => {
    const push = vi.fn();
    const testWrapper = mount(ContainersView, {
      global: {
        provide: { [Symbol.for('vuetify:layout')]: { mainRect } },
        stubs: { 'container-filter': true, 'container-item': true },
        mocks: { $router: { push } },
      },
    });
    testWrapper.vm.onUpdateKindChanged(['minor', 'patch']);

    expect(push).toHaveBeenCalledWith({
      query: expect.objectContaining({ 'update-kind': 'minor,patch' }),
    });
    testWrapper.vm.onUpdateKindChanged([]);
    expect(push.mock.calls[1][0].query).not.toHaveProperty('update-kind');
    testWrapper.unmount();
  });

  it.each([
    ['minor,patch', ['minor', 'patch']],
    ['major', ['major']],
  ])('reads update-kind=%s from the route query', async (queryValue, expected) => {
    const next = vi.fn();
    await ContainersView.beforeRouteEnter.call(
      ContainersView,
      { query: { 'update-kind': queryValue } },
      {},
      next,
    );
    const vm: any = { updateKindSelected: [] };
    next.mock.calls[0][0](vm);

    expect(vm.updateKindSelected).toEqual(expected);
  });

  it('lists other update candidates by kind, excluding the main update', () => {
    expect(
      wrapper.vm.getOtherUpdateCandidates({
        result: {
          tag: '2024.12.1',
          candidates: { minor: '2024.12.1', patch: '2024.07.3', major: '2025.01.0' },
        },
      }),
    ).toEqual([
      { kind: 'major', tag: '2025.01.0' },
      { kind: 'patch', tag: '2024.07.3' },
    ]);
    expect(wrapper.vm.getOtherUpdateCandidates({ result: { tag: '1.0.0' } })).toEqual([]);
  });

  it('includes candidate kinds in update kind options and filters by them', async () => {
    wrapper.vm.containers = [
      {
        id: '1',
        updateAvailable: true,
        updateKind: { kind: 'tag', semverDiff: 'minor' },
        result: { tag: '2024.12.1', candidates: { minor: '2024.12.1', patch: '2024.07.3' } },
      },
      { id: '2', updateAvailable: true, updateKind: { kind: 'tag', semverDiff: 'major' } },
    ];
    await wrapper.vm.$nextTick();
    expect(wrapper.vm.updateKinds).toEqual(['major', 'minor', 'patch']);

    wrapper.vm.updateKindSelected = ['patch'];
    await wrapper.vm.$nextTick();
    expect(wrapper.vm.containersFiltered.map((c) => c.id)).toEqual(['1']);
  });

  it('maps semver diffs to chip colors', () => {
    expect(wrapper.vm.getSemverDiffColor('major')).toBe('error');
    expect(wrapper.vm.getSemverDiffColor('minor')).toBe('warning');
    expect(wrapper.vm.getSemverDiffColor('patch')).toBe('success');
    expect(wrapper.vm.getSemverDiffColor('rebuild')).toBe('info');
    expect(wrapper.vm.getSemverDiffColor(undefined)).toBe('info');
  });

  it('computes all container labels correctly', () => {
    const labels = wrapper.vm.allContainerLabels;
    expect(labels).toContain('app');
    expect(labels).toContain('env');
  });

  it('filters containers by registry', async () => {
    wrapper.vm.registrySelected = 'hub';
    await wrapper.vm.$nextTick();

    const filtered = wrapper.vm.containersFiltered;
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('1');
  });

  it('computes stacks correctly', () => {
    expect(wrapper.vm.stacks).toEqual(['monitoring', 'web']);
  });

  it('filters containers by stack', async () => {
    wrapper.vm.stackSelected = 'monitoring';
    await wrapper.vm.$nextTick();

    const filtered = wrapper.vm.containersFiltered;
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('1');
  });

  it('filters containers by search query matching name or stack', async () => {
    wrapper.vm.searchQuery = 'web';
    await wrapper.vm.$nextTick();

    const filtered = wrapper.vm.containersFiltered;
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('2');
  });

  it('sets stack filter when onStackChipClick is called', async () => {
    wrapper.vm.onStackChipClick('web');
    await wrapper.vm.$nextTick();

    expect(wrapper.vm.stackSelected).toBe('web');
    expect(wrapper.vm.containersFiltered).toHaveLength(1);
    expect(wrapper.vm.containersFiltered[0].id).toBe('2');
  });

  it('filters containers by watcher', async () => {
    wrapper.vm.watcherSelected = 'docker';
    await wrapper.vm.$nextTick();

    const filtered = wrapper.vm.containersFiltered;
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('2');
  });

  it('filters containers by update available', async () => {
    wrapper.vm.updateAvailableSelected = true;
    await wrapper.vm.$nextTick();

    const filtered = wrapper.vm.containersFiltered;
    expect(filtered).toHaveLength(1);
    expect(filtered[0].updateAvailable).toBe(true);
  });

  it('sorts containers by oldest first when enabled', async () => {
    wrapper.vm.oldestFirst = true;
    await wrapper.vm.$nextTick();

    const filtered = wrapper.vm.containersFiltered;
    expect(filtered[0].id).toBe('1'); // Created 2023-01-01
    expect(filtered[1].id).toBe('2'); // Created 2023-01-02
  });

  it('groups containers by label', async () => {
    expect(wrapper.vm.groupBy).toEqual([]);

    wrapper.vm.groupByLabel = 'app';
    await wrapper.vm.$nextTick();

    expect(wrapper.vm.groupBy).toEqual([{ key: 'containerGroup', order: 'asc' }]);
  });

  it('configures v-data-table with page-by="auto" and dynamic key based on groupByLabel', async () => {
    let dataTable = wrapper.findComponent({ name: 'VDataTable' });
    if (!dataTable.exists()) {
      dataTable = wrapper.findComponent('v-data-table');
    }
    expect(dataTable.exists()).toBe(true);
    expect(dataTable.props('pageBy') || dataTable.attributes('page-by')).toBe('auto');

    expect(wrapper.vm.groupByLabel).toBe('');
    wrapper.vm.groupByLabel = 'app';
    await wrapper.vm.$nextTick();

    const updatedDataTable = wrapper.findComponent({ name: 'VDataTable' }).exists()
      ? wrapper.findComponent({ name: 'VDataTable' })
      : wrapper.findComponent('v-data-table');
    expect(updatedDataTable.props('pageBy') || updatedDataTable.attributes('page-by')).toBe('auto');
  });

  it('correctly sets containerGroup and sorts items with dotted labels (e.g. com.docker.compose.project)', async () => {
    wrapper.vm.containers = [
      {
        id: '1',
        displayName: 'Container Z',
        image: { registry: { name: 'hub' } },
        labels: { 'com.docker.compose.project': 'project-z' }
      },
      {
        id: '2',
        displayName: 'Container A',
        image: { registry: { name: 'hub' } },
        labels: { 'com.docker.compose.project': 'project-a' }
      },
      {
        id: '3',
        displayName: 'Container No Label',
        image: { registry: { name: 'hub' } },
        labels: {}
      }
    ];

    wrapper.vm.groupByLabel = 'com.docker.compose.project';
    await wrapper.vm.$nextTick();

    expect(wrapper.vm.groupBy).toEqual([{ key: 'containerGroup', order: 'asc' }]);

    const filtered = wrapper.vm.containersFiltered;
    expect(filtered).toHaveLength(3);
    // Group 'project-a' comes first
    expect(filtered[0].id).toBe('2');
    expect(filtered[0].containerGroup).toBe('project-a');
    // Group 'project-z' comes second
    expect(filtered[1].id).toBe('1');
    expect(filtered[1].containerGroup).toBe('project-z');
    // Containers with missing label group under '(empty)' and come last
    expect(filtered[2].id).toBe('3');
    expect(filtered[2].containerGroup).toBe('(empty)');
  });

  it('handles registry filter change', async () => {
    await wrapper.vm.onRegistryChanged('hub');

    expect(wrapper.vm.registrySelected).toBe('hub');
  });

  it('handles watcher filter change', async () => {
    await wrapper.vm.onWatcherChanged('docker');

    expect(wrapper.vm.watcherSelected).toBe('docker');
  });

  it('handles update available toggle', async () => {
    const initialValue = wrapper.vm.updateAvailableSelected;
    await wrapper.vm.onUpdateAvailableChanged();

    expect(wrapper.vm.updateAvailableSelected).toBe(!initialValue);
  });

  it('handles oldest first toggle', async () => {
    const initialValue = wrapper.vm.oldestFirst;
    await wrapper.vm.onOldestFirstChanged();

    expect(wrapper.vm.oldestFirst).toBe(!initialValue);
  });

  it('handles group by label change', async () => {
    await wrapper.vm.onGroupByLabelChanged('env');

    expect(wrapper.vm.groupByLabel).toBe('env');
  });

  it('confirms container for deletion', async () => {
    const containerToDelete = mockContainers[0];
    
    wrapper.vm.confirmDelete(containerToDelete);

    expect(wrapper.vm.containerToDelete).toEqual(containerToDelete);
    expect(wrapper.vm.dialogDelete).toBe(true);
  });

  it('deletes container successfully', async () => {
    (deleteContainer as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

    const containerToDelete = mockContainers[0];
    wrapper.vm.confirmDelete(containerToDelete);
    await wrapper.vm.executeDelete();

    expect(deleteContainer).toHaveBeenCalledWith('1');
    expect(wrapper.vm.containers).toHaveLength(1);
    expect(wrapper.vm.containerToDelete).toBeNull();
  });

  it('handles delete container error', async () => {
    (deleteContainer as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Delete failed'));

    wrapper.vm.$eventBus = { emit: vi.fn() };

    const containerToDelete = mockContainers[0];
    wrapper.vm.confirmDelete(containerToDelete);
    await wrapper.vm.executeDelete();

    // Container should still be in the list
    expect(wrapper.vm.containers).toHaveLength(2);
    expect(wrapper.vm.$eventBus.emit).toHaveBeenCalledWith("notify", "Error when trying to delete the container (Delete failed)", "error");
    expect(wrapper.vm.containerToDelete).toBeNull();
  });

  it('shows no containers message when list is empty', async () => {
    expect(wrapper.text()).not.toContain('No containers found');

    wrapper.vm.containers = [];
    await wrapper.vm.$nextTick();

    expect(wrapper.vm.containersFiltered).toHaveLength(0);
    expect(wrapper.text()).toContain('mdi-docker');
    expect(wrapper.text()).toContain('No containers found');
    expect(wrapper.text()).toContain('Try adjusting your filters');
  });

  describe('slide-over container drawer', () => {
    it('opens drawer on openContainerDrawer with update tab if result present', () => {
      const containerWithResult = {
        ...mockContainers[0],
        result: { link: 'https://example.com' }
      };

      wrapper.vm.openContainerDrawer(containerWithResult);

      expect(wrapper.vm.drawerOpen).toBe(true);
      expect(wrapper.vm.selectedContainer).toEqual(containerWithResult);
      expect(wrapper.vm.drawerTab).toBe('update');
    });

    it('opens drawer on openContainerDrawer with triggers tab if no result', () => {
      const containerWithoutResult = {
        ...mockContainers[1],
        result: null
      };

      wrapper.vm.openContainerDrawer(containerWithoutResult);

      expect(wrapper.vm.drawerOpen).toBe(true);
      expect(wrapper.vm.selectedContainer).toEqual(containerWithoutResult);
      expect(wrapper.vm.drawerTab).toBe('triggers');
    });

    it('keeps the full drawer heading on phones and retains desktop truncation', async () => {
      const originalWidth = window.innerWidth;
      const displayName = 'mock-container-'.repeat(12);
      const watcher = 'mock-watcher-'.repeat(12);
      try {
        wrapper.vm.openContainerDrawer({ ...mockContainers[0], displayName, watcher });
        for (const width of [320, 1440]) {
          window.innerWidth = width;
          window.dispatchEvent(new Event('resize'));
          await wrapper.vm.$nextTick();

          const heading = wrapper.get('.detail-heading');
          const wording = heading.get('.detail-wording');
          expect(wording.get('.text-title-medium').text()).toBe(displayName);
          expect(wording.get('.text-body-small').text()).toContain(watcher);
          expect(heading.get('.detail-icon').classes().includes('mr-3')).toBe(width === 1440);
          expect(wording.classes().includes('text-truncate')).toBe(width === 1440);
          expect(wrapper.get('.detail-actions').find('[title="Close details"]').exists()).toBe(true);
          expect(wrapper.get('.detail-tabs').exists()).toBe(true);
        }
      } finally {
        window.innerWidth = originalWidth;
        window.dispatchEvent(new Event('resize'));
      }
    });

    it('handles onRowClick properly', () => {
      const rowItem = { item: { raw: mockContainers[0] } };
      wrapper.vm.onRowClick({}, rowItem);

      expect(wrapper.vm.drawerOpen).toBe(true);
      expect(wrapper.vm.selectedContainer).toEqual(mockContainers[0]);
    });

    it('closes drawer when the selected container is deleted', async () => {
      (deleteContainer as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

      wrapper.vm.openContainerDrawer(mockContainers[0]);
      expect(wrapper.vm.drawerOpen).toBe(true);

      wrapper.vm.confirmDelete(mockContainers[0]);
      await wrapper.vm.executeDelete();

      expect(wrapper.vm.drawerOpen).toBe(false);
      expect(wrapper.vm.selectedContainer).toBeNull();
    });
  });

  describe('table headers and sorting', () => {
    it('defines sortable headers for all columns', () => {
      const headers = wrapper.vm.headers;
      expect(headers).toHaveLength(7);
      
      const keys = headers.map((h: any) => h.key);
      expect(keys).toEqual(['watcher', 'registry', 'stack', 'displayName', 'currentVersion', 'update', 'actions']);

      headers.filter((h: any) => h.key !== 'actions').forEach((header: any) => {
        expect(header.sortable).toBe(true);
      });
    });

    it('resolves header values correctly for nested properties', () => {
      const headers = wrapper.vm.headers;
      const sampleItem = {
        name: 'test-name',
        displayName: 'Test Display',
        watcher: 'docker-local',
        stack: 'test-stack',
        image: {
          registry: { name: 'quay' },
          tag: { value: '1.2.3' }
        },
        updateAvailable: true,
        updateKind: { remoteValue: '1.3.0' }
      };

      const watcherHeader = headers.find((h: any) => h.key === 'watcher');
      const registryHeader = headers.find((h: any) => h.key === 'registry');
      const stackHeader = headers.find((h: any) => h.key === 'stack');
      const containerHeader = headers.find((h: any) => h.key === 'displayName');
      const versionHeader = headers.find((h: any) => h.key === 'currentVersion');
      const updateHeader = headers.find((h: any) => h.key === 'update');

      expect(watcherHeader.value(sampleItem)).toBe('docker-local');
      expect(registryHeader.value(sampleItem)).toBe('quay');
      expect(stackHeader.value(sampleItem)).toBe('test-stack');
      expect(containerHeader.value(sampleItem)).toBe('Test Display');
      expect(versionHeader.value(sampleItem)).toBe('1.2.3');
      expect(updateHeader.value(sampleItem)).toBe('1.3.0');
    });

    it('sorts versions numerically with sortRaw', () => {
      const versionHeader = wrapper.vm.headers.find((h: any) => h.key === 'currentVersion');
      const item1 = { image: { tag: { value: '1.2.0' } } };
      const item2 = { image: { tag: { value: '1.10.0' } } };

      // 1.2.0 should come before 1.10.0 in numeric order (negative result)
      expect(versionHeader.sortRaw(item1, item2)).toBeLessThan(0);
      expect(versionHeader.sortRaw(item2, item1)).toBeGreaterThan(0);
    });

    it('sorts updates with sortRaw prioritizing available updates', () => {
      const updateHeader = wrapper.vm.headers.find((h: any) => h.key === 'update');
      const itemWithUpdate = {
        displayName: 'b',
        updateAvailable: true,
        updateKind: { remoteValue: '2.0.0' }
      };
      const itemWithoutUpdate = {
        displayName: 'a',
        updateAvailable: false
      };

      // Item with update should come before item without update
      expect(updateHeader.sortRaw(itemWithUpdate, itemWithoutUpdate)).toBeLessThan(0);
      expect(updateHeader.sortRaw(itemWithoutUpdate, itemWithUpdate)).toBeGreaterThan(0);
    });

    it('resets all filter state and updates query params on onResetFilters', () => {
      wrapper.vm.registrySelected = 'hub';
      wrapper.vm.watcherSelected = 'local';
      wrapper.vm.stackSelected = 'monitoring';
      wrapper.vm.searchQuery = 'test';
      wrapper.vm.updateKindSelected = ['minor'];
      wrapper.vm.groupByLabel = 'app';
      wrapper.vm.updateAvailableSelected = true;
      wrapper.vm.oldestFirst = true;

      wrapper.vm.onResetFilters();

      expect(wrapper.vm.registrySelected).toBe('');
      expect(wrapper.vm.watcherSelected).toBe('');
      expect(wrapper.vm.stackSelected).toBe('');
      expect(wrapper.vm.searchQuery).toBe('');
      expect(wrapper.vm.updateKindSelected).toEqual([]);
      expect(wrapper.vm.groupByLabel).toBe('');
      expect(wrapper.vm.updateAvailableSelected).toBe(false);
      expect(wrapper.vm.oldestFirst).toBe(false);
    });
  });

  describe('items-per-page persistence', () => {
    it('defaults itemsPerPage to 10 when neither user nor server config is set', () => {
      const testWrapper = mount(ContainersView, {
        global: {
          provide: { [Symbol.for('vuetify:layout')]: { mainRect } },
          stubs: {
            'container-filter': true,
            'container-item': true,
          },
        },
      });
      expect(testWrapper.vm.itemsPerPage).toBe(10);
      testWrapper.unmount();
    });

    it('uses server configuration when user preference is not set (including -1 / All)', () => {
      setServerConfig({ ui: { itemsperpage: -1 } });
      const testWrapper = mount(ContainersView, {
        global: {
          provide: { [Symbol.for('vuetify:layout')]: { mainRect } },
          stubs: {
            'container-filter': true,
            'container-item': true,
          },
        },
      });
      expect(testWrapper.vm.itemsPerPage).toBe(-1);
      testWrapper.unmount();
    });

    it('prioritizes user preference over server configuration', () => {
      setServerConfig({ ui: { itemsperpage: 25 } });
      setCurrentUser({
        id: 'u1',
        username: 'alice',
        role: 'rw',
        provider: 'local',
        preferences: { itemsPerPage: 100 },
      });
      const testWrapper = mount(ContainersView, {
        global: {
          provide: { [Symbol.for('vuetify:layout')]: { mainRect } },
          stubs: {
            'container-filter': true,
            'container-item': true,
          },
        },
      });
      expect(testWrapper.vm.itemsPerPage).toBe(100);
      testWrapper.unmount();
    });

    it('persists itemsPerPage via updatePreferences when changed', async () => {
      (updatePreferences as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: 'u1',
        username: 'alice',
        role: 'rw',
        provider: 'local',
        preferences: { itemsPerPage: 50 },
      });
      wrapper.vm.itemsPerPage = 50;
      await wrapper.vm.$nextTick();
      expect(updatePreferences).toHaveBeenCalledWith({ itemsPerPage: 50 });
    });
  });

  describe('snooze functionality', () => {
    it('opens snooze dialog with default duration', () => {
      const target = mockContainers[0];
      wrapper.vm.openSnoozeDialog(target);
      expect(wrapper.vm.containerToSnooze).toEqual(target);
      expect(wrapper.vm.snoozeDuration).toBe('indefinitely');
      expect(wrapper.vm.dialogSnooze).toBe(true);
    });

    it('executes snooze indefinitely and updates container', async () => {
      const target = { ...mockContainers[0], result: { tag: '1.2.0' } };
      wrapper.vm.containers = [target];
      wrapper.vm.containerToSnooze = target;
      wrapper.vm.snoozeDuration = 'indefinitely';

      const updated = {
        ...target,
        snoozedVersion: '1.2.0',
        isSnoozed: true,
        updateAvailable: false,
      };
      snoozeContainer.mockResolvedValue(updated);

      await wrapper.vm.executeSnooze();

      expect(snoozeContainer).toHaveBeenCalledWith('1', {
        version: '1.2.0',
        until: undefined,
      });
      expect(wrapper.vm.containers[0].isSnoozed).toBe(true);
      expect(wrapper.vm.containers[0].updateAvailable).toBe(false);
      expect(wrapper.vm.dialogSnooze).toBe(false);
    });

    it('executes snooze with duration 1_day', async () => {
      const target = { ...mockContainers[0], result: { tag: '1.2.0' } };
      wrapper.vm.containers = [target];
      wrapper.vm.containerToSnooze = target;
      wrapper.vm.snoozeDuration = '1_day';

      snoozeContainer.mockResolvedValue({
        ...target,
        snoozedVersion: '1.2.0',
        isSnoozed: true,
        updateAvailable: false,
      });

      const before = Date.now();
      await wrapper.vm.executeSnooze();
      const after = Date.now();

      expect(snoozeContainer).toHaveBeenCalled();
      const callArgs = snoozeContainer.mock.calls[0];
      expect(callArgs[0]).toBe('1');
      expect(callArgs[1].version).toBe('1.2.0');
      expect(callArgs[1].until).toBeGreaterThanOrEqual(before + 24 * 60 * 60 * 1000);
      expect(callArgs[1].until).toBeLessThanOrEqual(after + 24 * 60 * 60 * 1000);
    });

    it('executes unsnooze and updates container', async () => {
      const target = {
        ...mockContainers[0],
        snoozedVersion: '1.2.0',
        isSnoozed: true,
        updateAvailable: false,
      };
      wrapper.vm.containers = [target];

      const unsnoozed = {
        ...target,
        snoozedVersion: undefined,
        snoozedUntil: undefined,
        isSnoozed: false,
        updateAvailable: true,
      };
      unsnoozeContainer.mockResolvedValue(unsnoozed);

      await wrapper.vm.executeUnsnooze(target);

      expect(unsnoozeContainer).toHaveBeenCalledWith('1');
      expect(wrapper.vm.containers[0].isSnoozed).toBe(false);
      expect(wrapper.vm.containers[0].updateAvailable).toBe(true);
    });

    it('includes actions header', () => {
      const actionHeader = wrapper.vm.headers.find((h) => h.key === 'actions');
      expect(actionHeader).toBeDefined();
      expect(actionHeader.title).toBe('Actions');
    });
  });

  describe('cool-down period', () => {
    it('handles cooling down containers correctly in view and drawer', async () => {
      const coolingContainer = {
        id: 'cool-1',
        displayName: 'Cooling App',
        watcher: 'local',
        image: { registry: { name: 'hub' }, tag: { value: '1.0.0' } },
        updateAvailable: false,
        isCoolingDown: true,
        coolingDownUntil: Date.now() + 3600000,
        result: { tag: '2.0.0' },
      };
      wrapper.vm.onRefreshAllContainers([coolingContainer]);
      await wrapper.vm.$nextTick();

      expect(wrapper.vm.containers).toHaveLength(1);
      expect(wrapper.vm.containers[0].isCoolingDown).toBe(true);
      expect(wrapper.vm.containers[0].coolingDownUntil).toBeDefined();

      wrapper.vm.onRowClick(null, { item: coolingContainer });
      expect(wrapper.vm.drawerOpen).toBe(true);
      expect(wrapper.vm.selectedContainer.isCoolingDown).toBe(true);
      expect(wrapper.vm.drawerTab).toBe('update');
    });
  });

  describe('manual update dialog', () => {
    it('opens update dialog on openUpdateDialog', () => {
      expect(wrapper.vm.dialogUpdate).toBe(false);
      expect(wrapper.vm.containerToUpdate).toBeNull();

      wrapper.vm.openUpdateDialog(mockContainers[0]);

      expect(wrapper.vm.dialogUpdate).toBe(true);
      expect(wrapper.vm.containerToUpdate).toEqual(mockContainers[0]);
    });

    it('refreshes containers on onContainerUpdated', async () => {
      (getAllContainers as ReturnType<typeof vi.fn>).mockClear();

      await wrapper.vm.onContainerUpdated();

      expect(getAllContainers).toHaveBeenCalled();
    });
  });

  describe('SSE events', () => {
    it('registers event listeners on mount and unregisters on unmount', () => {
      const onSpy = vi.spyOn(eventService, 'on');
      const offSpy = vi.spyOn(eventService, 'off');

      const testWrapper = mount(ContainersView, {
        global: {
          provide: { [Symbol.for('vuetify:layout')]: { mainRect } },
          stubs: {
            'container-filter': true,
            'container-item': true,
          },
        },
      });

      expect(onSpy).toHaveBeenCalledWith('wud:container-added', expect.any(Function));
      expect(onSpy).toHaveBeenCalledWith('wud:container-updated', expect.any(Function));
      expect(onSpy).toHaveBeenCalledWith('wud:container-removed', expect.any(Function));
      expect(onSpy).toHaveBeenCalledWith('wud:container-report', expect.any(Function));
      expect(onSpy).toHaveBeenCalledWith('wud:watch-stop', expect.any(Function));

      testWrapper.unmount();

      expect(offSpy).toHaveBeenCalledWith('wud:container-added', expect.any(Function));
      expect(offSpy).toHaveBeenCalledWith('wud:container-updated', expect.any(Function));
      expect(offSpy).toHaveBeenCalledWith('wud:container-removed', expect.any(Function));
      expect(offSpy).toHaveBeenCalledWith('wud:container-report', expect.any(Function));
      expect(offSpy).toHaveBeenCalledWith('wud:watch-stop', expect.any(Function));

      onSpy.mockRestore();
      offSpy.mockRestore();
    });

    it('adds container on onSseContainerAdded', () => {
      const newContainer = { id: '3', displayName: 'Container 3', watcher: 'docker' };
      wrapper.vm.onSseContainerAdded(newContainer);
      expect(wrapper.vm.containers).toContainEqual(expect.objectContaining({ id: '3' }));
    });

    it('updates existing container on onSseContainerAdded if already present', () => {
      const updatedContainer1 = { id: '1', displayName: 'Container 1 Updated', watcher: 'local' };
      wrapper.vm.onSseContainerAdded(updatedContainer1);
      const found = wrapper.vm.containers.find((c: any) => c.id === '1');
      expect(found.displayName).toBe('Container 1 Updated');
    });

    it('updates container on onSseContainerUpdated', () => {
      const updatedContainer = { id: '2', displayName: 'Container 2 Updated' };
      wrapper.vm.onSseContainerUpdated(updatedContainer);
      const found = wrapper.vm.containers.find((c: any) => c.id === '2');
      expect(found.displayName).toBe('Container 2 Updated');
    });

    it('adds container on onSseContainerUpdated if not already present', () => {
      const newContainer = { id: '4', displayName: 'Container 4' };
      wrapper.vm.onSseContainerUpdated(newContainer);
      expect(wrapper.vm.containers).toContainEqual(expect.objectContaining({ id: '4' }));
    });

    it('updates selectedContainer on onSseContainerUpdated if matching', () => {
      const container = { id: '100', displayName: 'Container 100' };
      wrapper.vm.containers = [container];
      wrapper.vm.openContainerDrawer(container);
      expect(wrapper.vm.selectedContainer.displayName).toBe('Container 100');

      wrapper.vm.onSseContainerUpdated({ id: '100', displayName: 'Container 100 Renamed' });
      expect(wrapper.vm.selectedContainer.displayName).toBe('Container 100 Renamed');
    });

    it('removes container and closes drawer if selected on onSseContainerRemoved', () => {
      const container = { id: '200', displayName: 'Container 200' };
      wrapper.vm.containers = [container];
      wrapper.vm.openContainerDrawer(container);
      expect(wrapper.vm.drawerOpen).toBe(true);

      wrapper.vm.onSseContainerRemoved({ id: '200' });
      expect(wrapper.vm.containers.some((c: any) => c.id === '200')).toBe(false);
      expect(wrapper.vm.drawerOpen).toBe(false);
      expect(wrapper.vm.selectedContainer).toBeNull();
    });

    it('removes container when id string passed to onSseContainerRemoved', () => {
      wrapper.vm.onSseContainerRemoved('2');
      expect(wrapper.vm.containers.some((c: any) => c.id === '2')).toBe(false);
    });

    it('updates container via onSseContainerReport', () => {
      const report = {
        container: { id: '1', displayName: 'Container 1 Reported' },
        changed: true,
      };
      wrapper.vm.onSseContainerReport(report);
      const found = wrapper.vm.containers.find((c: any) => c.id === '1');
      expect(found.displayName).toBe('Container 1 Reported');
    });

    it('reconciles containers on onSseWatchStop', async () => {
      const refreshed = [{ id: '10', displayName: 'Container 10' }];
      (getAllContainers as ReturnType<typeof vi.fn>).mockResolvedValueOnce(refreshed);

      await wrapper.vm.onSseWatchStop();
      expect(getAllContainers).toHaveBeenCalled();
      expect(wrapper.vm.containers).toEqual(refreshed);
    });
  });

  describe('rich metadata & direct actions in container list', () => {
    function mountWithSlotStubs() {
      return mount(ContainersView, {
        global: {
          provide: { [Symbol.for('vuetify:layout')]: { mainRect } },
          stubs: {
            'container-filter': true,
            'container-item': true,
            'v-data-table': {
              template: `
                <div class="v-data-table">
                  <div v-for="item in items" :key="item.id" class="table-row">
                    <slot name="item.displayName" :item="item" />
                    <slot name="item.currentVersion" :item="item" />
                    <slot name="item.update" :item="item" />
                    <slot name="item.actions" :item="item" />
                  </div>
                </div>
              `,
              props: ['items'],
            },
            'v-list-item': {
              template: '<div class="v-list-item" :data-title="title" :data-href="href">{{ title }}<slot /></div>',
              props: ['title', 'href'],
            },
            'v-tooltip': {
              template: '<div class="v-tooltip"><slot name="activator" :props="{}" /><slot /></div>',
            },
            'v-btn': {
              template: '<a class="v-btn" :href="href"><slot /></a>',
              props: ['href'],
            },
          },
        },
      });
    }

    it('renders official badge icon for official images', async () => {
      const testWrapper = mountWithSlotStubs();
      testWrapper.vm.onRefreshAllContainers([
        {
          id: 'official-1',
          displayName: 'Official App',
          watcher: 'local',
          image: { tag: { value: '1.0.0' }, registry: { name: 'hub' } },
          isOfficial: true,
          updateAvailable: false,
        },
        {
          id: 'unofficial-2',
          displayName: 'Unofficial App',
          watcher: 'local',
          image: { tag: { value: '1.0.0' }, registry: { name: 'hub' } },
          isOfficial: false,
          updateAvailable: false,
        },
      ]);
      await testWrapper.vm.$nextTick();

      const html = testWrapper.html();
      expect(html).toContain('Official App');
      expect(html).toContain('Unofficial App');
      expect(html).toContain('mdi-check-decagram');
      expect(html).toContain('Official Docker Image');
      testWrapper.unmount();
    });

    it('renders an upstream tracking indicator for locally built images (#664)', async () => {
      const testWrapper = mountWithSlotStubs();
      testWrapper.vm.onRefreshAllContainers([
        {
          id: 'upstream-1',
          displayName: 'Caddy Porkbun',
          watcher: 'local',
          image: {
            tag: { value: '2.9.1-alpine' },
            registry: { name: 'hub' },
            upstream: {
              ref: 'caddy',
              source: 'label',
              name: 'library/caddy',
              registry: { name: 'hub' },
              tag: '2.9.1-alpine',
            },
          },
          updateAvailable: false,
        },
        {
          id: 'regular-2',
          displayName: 'Regular App',
          watcher: 'local',
          image: { tag: { value: '1.0.0' }, registry: { name: 'hub' } },
          updateAvailable: false,
        },
      ]);
      await testWrapper.vm.$nextTick();

      const html = testWrapper.html();
      expect(html).toContain('Caddy Porkbun');
      expect(html).toContain('mdi-source-branch');
      expect(html).toContain('library/caddy:2.9.1-alpine');
      expect((html.match(/mdi-source-branch/g) || []).length).toBe(1);
      testWrapper.unmount();
    });

    it('matches the search query against the tracked upstream image (#664)', async () => {
      const testWrapper = mountWithSlotStubs();
      testWrapper.vm.onRefreshAllContainers([
        {
          id: 'upstream-1',
          displayName: 'Porkbun Proxy',
          name: 'porkbun-proxy',
          watcher: 'local',
          image: {
            name: 'library/caddy-porkbun',
            tag: { value: '2.9.1-alpine' },
            registry: { name: 'hub' },
            upstream: {
              ref: 'caddy',
              source: 'label',
              name: 'library/caddy',
              registry: { name: 'hub' },
              tag: '2.9.1-alpine',
            },
          },
          updateAvailable: false,
        },
        {
          id: 'regular-2',
          displayName: 'Regular App',
          name: 'regular-app',
          watcher: 'local',
          image: { name: 'org/regular', tag: { value: '1.0.0' }, registry: { name: 'hub' } },
          updateAvailable: false,
        },
      ]);
      testWrapper.vm.searchQuery = 'library/caddy';
      await testWrapper.vm.$nextTick();

      const filtered = testWrapper.vm.containersFiltered;
      expect(filtered).toHaveLength(1);
      expect(filtered[0].id).toBe('upstream-1');
      testWrapper.unmount();
    });

    it('renders 1-click changelog button when updateAvailable is true and changelogUrl is present', async () => {
      const testWrapper = mountWithSlotStubs();
      testWrapper.vm.onRefreshAllContainers([
        {
          id: 'updatable-with-changelog',
          displayName: 'Changelog App',
          watcher: 'local',
          image: { tag: { value: '1.0.0' }, registry: { name: 'hub' } },
          result: { tag: '2.0.0', changelogUrl: 'https://example.com/release-notes/2.0.0' },
          updateAvailable: true,
          changelogUrl: 'https://example.com/release-notes',
        },
      ]);
      await testWrapper.vm.$nextTick();

      const html = testWrapper.html();
      expect(html).toContain('https://example.com/release-notes/2.0.0');
      expect(html).toContain('View release notes for 2.0.0');
      expect(html).toContain('Release notes (2.0.0)');
      testWrapper.unmount();
    });

    it('renders context menu metadata links (docs, changelog, source)', async () => {
      const testWrapper = mountWithSlotStubs();
      testWrapper.vm.onRefreshAllContainers([
        {
          id: 'rich-meta-app',
          displayName: 'Rich Meta App',
          watcher: 'local',
          image: { tag: { value: '1.0.0' }, registry: { name: 'hub' } },
          documentationUrl: 'https://example.com/docs',
          changelogUrl: 'https://example.com/changelog',
          upstreamUrl: 'https://example.com/source',
          updateAvailable: false,
        },
      ]);
      await testWrapper.vm.$nextTick();

      const html = testWrapper.html();
      expect(html).toContain('Documentation');
      expect(html).toContain('https://example.com/docs');
      expect(html).toContain('Changelog');
      expect(html).toContain('https://example.com/changelog');
      expect(html).toContain('Source code');
      expect(html).toContain('https://example.com/source');
      testWrapper.unmount();
    });

    it('renders OCI version subtext for floating tags and digest updates (#1607)', async () => {
      const testWrapper = mountWithSlotStubs();
      const fullDigest =
        'sha256:9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c';
      testWrapper.vm.onRefreshAllContainers([
        {
          id: 'ha-stable',
          displayName: 'Home Assistant',
          watcher: 'local',
          image: {
            tag: { value: 'stable' },
            version: '2026.11.2',
            registry: { name: 'ghcr' },
          },
          result: {
            version: '2026.11.3',
            digest: fullDigest,
          },
          updateAvailable: true,
          updateKind: {
            kind: 'digest',
            localValue: 'sha256:111122223333444455556666',
            remoteValue: fullDigest,
            semverDiff: 'patch',
          },
        },
        {
          id: 'traefik-dup',
          displayName: 'Traefik',
          watcher: 'local',
          image: {
            tag: { value: 'v3.2.0' },
            version: '3.2.0',
            registry: { name: 'hub' },
          },
          result: {
            tag: 'v3.3.1',
            version: '3.3.1',
          },
          updateAvailable: true,
          updateKind: {
            kind: 'tag',
            localValue: 'v3.2.0',
            remoteValue: 'v3.3.1',
            semverDiff: 'minor',
          },
        },
      ]);
      await testWrapper.vm.$nextTick();

      const rows = testWrapper.findAll('.table-row');
      expect(rows).toHaveLength(2);

      // Home Assistant row: tag "stable" + secondary "2026.11.2"; update "2026.11.3" + short digest
      const haRow = rows[0];
      expect(haRow.text()).toContain('stable');
      expect(haRow.find('[data-testid="current-version-subtext"]').text()).toBe('2026.11.2');
      expect(haRow.text()).toContain('2026.11.3');
      expect(haRow.find('[data-testid="update-version-subtext"]').text()).toContain('sha256:9b8c7d6e');
      expect(haRow.text()).toContain(fullDigest);

      // Traefik row: duplicate version suppressed (no subtext in either column)
      const traefikRow = rows[1];
      expect(traefikRow.find('[data-testid="current-version-subtext"]').exists()).toBe(false);
      expect(traefikRow.find('[data-testid="update-version-subtext"]').exists()).toBe(false);
      expect(traefikRow.text()).toContain('v3.3.1');

      testWrapper.unmount();
    });

    it('renders rebuild subtext for same-version digest updates and tooltip-only OCI version for tag updates (#1607)', async () => {
      const testWrapper = mountWithSlotStubs();
      const fullDigest = 'sha256:abcdef0123456789abcdef0123456789';
      testWrapper.vm.onRefreshAllContainers([
        {
          id: 'rebuild-app',
          displayName: 'Alpha Rebuild',
          watcher: 'local',
          image: {
            tag: { value: 'stable' },
            version: '2026.11.2',
            registry: { name: 'ghcr' },
          },
          result: {
            version: '2026.11.2',
            digest: fullDigest,
          },
          updateAvailable: true,
          updateKind: {
            kind: 'digest',
            remoteValue: fullDigest,
            semverDiff: 'rebuild',
          },
        },
        {
          id: 'tag-app',
          displayName: 'Beta Tag',
          watcher: 'local',
          image: {
            tag: { value: '16-alpine' },
            version: '16.4.2',
            registry: { name: 'hub' },
          },
          result: {
            tag: '17-alpine',
            version: '17.2.0',
          },
          updateAvailable: true,
          updateKind: {
            kind: 'tag',
            localValue: '16-alpine',
            remoteValue: '17-alpine',
            semverDiff: 'major',
          },
        },
      ]);
      await testWrapper.vm.$nextTick();

      const rows = testWrapper.findAll('.table-row');
      expect(rows[0].find('[data-testid="update-version-subtext"]').text()).toContain('rebuild · sha256:abcdef01');
      expect(rows[0].text()).toContain('Same version rebuilt');

      // Tag update: no second line under update chip, OCI version shown in tooltip
      expect(rows[1].find('[data-testid="current-version-subtext"]').text()).toBe('16.4.2');
      expect(rows[1].find('[data-testid="update-version-subtext"]').exists()).toBe(false);
      expect(rows[1].text()).toContain('17-alpine');
      expect(rows[1].text()).toContain('Version: 17.2.0');

      // Tag update with unchanged inherited OCI version falls back to default copy tooltip (#1717)
      expect(
        testWrapper.vm.getNewVersionTooltip({
          image: { tag: { value: '3.3.3.1' }, version: '26.04' },
          result: { tag: '3.4.0.0', version: '26.04' },
          updateKind: {
            kind: 'tag',
            localValue: '3.3.3.1',
            remoteValue: '3.4.0.0',
          },
        }),
      ).toBe('Copy to clipboard');

      testWrapper.unmount();
    });

    it('formats snoozed digest versions cleanly using OCI version or shortened digest (#1607)', async () => {
      const testWrapper = mountWithSlotStubs();
      const digestA = 'sha256:11112222333344445555666677778888';
      const digestB = 'sha256:aaaa2222333344445555666677778888';
      testWrapper.vm.onRefreshAllContainers([
        {
          id: 'snoozed-with-version',
          displayName: 'Alpha Snoozed',
          watcher: 'local',
          image: { tag: { value: 'stable' }, registry: { name: 'ghcr' } },
          result: { digest: digestA, version: '2026.11.3' },
          updateAvailable: false,
          isSnoozed: true,
          snoozedVersion: digestA,
        },
        {
          id: 'snoozed-digest-only',
          displayName: 'Beta Snoozed',
          watcher: 'local',
          image: { tag: { value: 'latest' }, registry: { name: 'hub' } },
          result: { digest: digestB },
          updateAvailable: false,
          isSnoozed: true,
          snoozedVersion: digestB,
        },
      ]);
      await testWrapper.vm.$nextTick();

      const rows = testWrapper.findAll('.table-row');
      expect(rows[0].text()).toContain('Snoozed (2026.11.3)');
      expect(rows[0].text()).toContain(digestA);
      expect(rows[1].text()).toContain('Snoozed (sha256:aaaa2222');
      expect(rows[1].text()).toContain(digestB);

      testWrapper.unmount();
    });

    it('matches search queries against image.version, result.version, and image.tag.value (#1607)', async () => {
      wrapper.vm.containers = [
        {
          id: 'c-1',
          displayName: 'Home Assistant',
          watcher: 'local',
          image: { tag: { value: 'stable' }, version: '2026.11.2', registry: { name: 'ghcr' } },
          result: { version: '2026.11.3' },
          updateAvailable: true,
        },
        {
          id: 'c-2',
          displayName: 'Nginx',
          watcher: 'local',
          image: { tag: { value: '1.27-alpine' }, registry: { name: 'hub' } },
          updateAvailable: false,
        },
      ];

      wrapper.vm.searchQuery = '2026.11.2';
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.containersFiltered.map((c: any) => c.id)).toEqual(['c-1']);

      wrapper.vm.searchQuery = '2026.11.3';
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.containersFiltered.map((c: any) => c.id)).toEqual(['c-1']);

      wrapper.vm.searchQuery = '1.27-alpine';
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.containersFiltered.map((c: any) => c.id)).toEqual(['c-2']);
    });

    it('sorts digest updates by their OCI version in the Update column (#1607)', () => {
      const updateHeader = wrapper.vm.headers.find((h: any) => h.key === 'update');
      const itemA = {
        updateAvailable: true,
        image: { tag: { value: 'stable' } },
        result: { version: '2026.2.0', digest: 'sha256:ffffffffffffffff' },
        updateKind: { kind: 'digest', remoteValue: 'sha256:ffffffffffffffff' },
      };
      const itemB = {
        updateAvailable: true,
        image: { tag: { value: 'stable' } },
        result: { version: '2026.10.0', digest: 'sha256:0000000000000000' },
        updateKind: { kind: 'digest', remoteValue: 'sha256:0000000000000000' },
      };

      expect(updateHeader.sortRaw(itemA, itemB)).toBeLessThan(0);
      expect(updateHeader.sortRaw(itemB, itemA)).toBeGreaterThan(0);
    });
  });

  describe('batch selection', () => {
    const stackContainers = [
      { id: 'a', displayName: 'App', stack: 'shop', updateAvailable: true, image: { registry: { name: 'hub' } } },
      { id: 'b', displayName: 'Db', stack: 'shop', updateAvailable: true, image: { registry: { name: 'hub' } } },
      { id: 'c', displayName: 'Cache', stack: 'shop', updateAvailable: false, image: { registry: { name: 'hub' } } },
      { id: 'd', displayName: 'Other', stack: 'blog', updateAvailable: true, image: { registry: { name: 'hub' } } },
      { id: 'e', displayName: 'Loose', updateAvailable: true, image: { registry: { name: 'hub' } } },
    ];

    beforeEach(async () => {
      // Fresh copies: onSseContainerUpdated replaces entries in place
      wrapper.vm.containers = stackContainers.map((c) => ({ ...c }));
      await wrapper.vm.$nextTick();
    });

    it('only allows selecting containers with a plain available update', () => {
      expect(wrapper.vm.isSelectable(stackContainers[0])).toBe(true);
      expect(wrapper.vm.isSelectable(stackContainers[2])).toBe(false);
      expect(wrapper.vm.isSelectable(undefined)).toBe(false);
      // cool-down overrides and snoozed versions stay on the single-container dialog
      expect(wrapper.vm.isSelectable({ ...stackContainers[0], isCoolingDown: true })).toBe(false);
      expect(wrapper.vm.isSelectable({ ...stackContainers[0], isSnoozed: true })).toBe(false);
    });

    it('exposes the selected containers and ignores ids that are not selectable', async () => {
      wrapper.vm.selectedIds = ['a', 'c', 'unknown'];
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.selectedContainers.map((c) => c.id)).toEqual(['a']);
    });

    it('shows the selection bar only when something is selected', async () => {
      expect(wrapper.find('[data-testid="selection-bar"]').exists()).toBe(false);
      wrapper.vm.selectedIds = ['a'];
      await wrapper.vm.$nextTick();
      expect(wrapper.find('[data-testid="selection-bar"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="selection-bar"]').text()).toContain('1 selected');
    });

    it('offers to add the other updatable containers of the selected stacks', async () => {
      wrapper.vm.selectedIds = ['a'];
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.selectedStacks).toEqual(['shop']);
      expect(wrapper.vm.stackCompletionCandidates.map((c) => c.id)).toEqual(['b']);
      expect(wrapper.find('[data-testid="add-stacks"]').exists()).toBe(true);

      wrapper.vm.addStacksToSelection();
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.selectedIds).toEqual(['a', 'b']);
      expect(wrapper.vm.stackCompletionCandidates).toEqual([]);
      expect(wrapper.find('[data-testid="add-stacks"]').exists()).toBe(false);
    });

    it('does not offer stack completion for containers without a stack', async () => {
      wrapper.vm.selectedIds = ['e'];
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.selectedStacks).toEqual([]);
      expect(wrapper.vm.stackCompletionCandidates).toEqual([]);
    });

    it('clears the selection', async () => {
      wrapper.vm.selectedIds = ['a', 'd'];
      await wrapper.vm.$nextTick();
      await wrapper.find('[data-testid="clear-selection"]').trigger('click');
      expect(wrapper.vm.selectedIds).toEqual([]);
    });

    it('opens the batch update dialog with the selected containers', async () => {
      wrapper.vm.openBatchUpdateDialog();
      expect(wrapper.vm.dialogBatchUpdate).toBe(false);

      wrapper.vm.selectedIds = ['a', 'd'];
      await wrapper.vm.$nextTick();
      await wrapper.find('[data-testid="update-selected"]').trigger('click');
      expect(wrapper.vm.dialogBatchUpdate).toBe(true);
      expect(wrapper.vm.selectedContainers.map((c) => c.id)).toEqual(['a', 'd']);
    });

    it('clears the selection and refreshes after a batch update', async () => {
      const refreshSpy = vi.spyOn(wrapper.vm, 'refreshContainers').mockResolvedValue(undefined);
      wrapper.vm.selectedIds = ['a'];
      await wrapper.vm.onBatchUpdated();
      expect(wrapper.vm.selectedIds).toEqual([]);
      expect(refreshSpy).toHaveBeenCalled();
    });

    it('prunes selected ids when containers lose their update or disappear', async () => {
      wrapper.vm.selectedIds = ['a', 'b', 'd'];
      await wrapper.vm.$nextTick();
      wrapper.vm.containers = [
        { ...stackContainers[0], updateAvailable: false },
        stackContainers[1],
      ];
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.selectedIds).toEqual(['b']);
    });

    it('prunes selected ids when an SSE update removes a container update in place', async () => {
      wrapper.vm.selectedIds = ['a', 'b'];
      await wrapper.vm.$nextTick();
      // onSseContainerUpdated mutates the array in place: the shallow watcher does not fire
      wrapper.vm.onSseContainerUpdated({ id: 'a', updateAvailable: false });
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.selectedIds).toEqual(['b']);
      expect(wrapper.vm.containers.find((c) => c.id === 'a').updateAvailable).toBe(false);
    });

    it('keeps the selection when an SSE update leaves the container selectable', async () => {
      wrapper.vm.selectedIds = ['a'];
      await wrapper.vm.$nextTick();
      wrapper.vm.onSseContainerUpdated({ id: 'a', displayName: 'App renamed' });
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.selectedIds).toEqual(['a']);
    });

    it('hides the selection controls for read-only users', async () => {
      wrapper.vm.currentUser = { username: 'viewer', role: 'ro' };
      wrapper.vm.selectedIds = ['a'];
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.canWrite).toBe(false);
      expect(wrapper.find('[data-testid="selection-bar"]').exists()).toBe(false);
      expect(wrapper.find('.v-data-table thead .v-selection-control').exists()).toBe(false);
    });

    it('scopes stack completion to the watcher of the selected containers', async () => {
      wrapper.vm.containers = [
        { ...stackContainers[0], watcher: 'local' },
        { ...stackContainers[1], watcher: 'local' },
        { id: 'remote-a', displayName: 'Remote App', stack: 'shop', watcher: 'remote', updateAvailable: true, image: { registry: { name: 'hub' } } },
      ];
      wrapper.vm.selectedIds = ['a'];
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.stackCompletionCandidates.map((c) => c.id)).toEqual(['b']);
    });

    it('does not open the drawer when the row click comes from the selection checkbox', () => {
      const openSpy = vi.spyOn(wrapper.vm, 'openContainerDrawer');
      const target = { closest: vi.fn(() => ({})) };
      wrapper.vm.onRowClick({ target }, { item: stackContainers[0] });
      expect(target.closest).toHaveBeenCalledWith('.v-selection-control');
      expect(openSpy).not.toHaveBeenCalled();

      wrapper.vm.onRowClick({ target: { closest: () => null } }, { item: stackContainers[0] });
      expect(openSpy).toHaveBeenCalledWith(stackContainers[0]);
    });
  });

  describe('one-click upstream source link & drawer quick-links (#1620)', () => {
    function mountWithActionSlots() {
      return mount(ContainersView, {
        global: {
          provide: { [Symbol.for('vuetify:layout')]: { mainRect } },
          stubs: {
            'container-filter': true,
            'container-item': true,
            'v-data-table': {
              template: `
                <div class="v-data-table">
                  <div v-for="item in items" :key="item.id" class="table-row">
                    <slot name="item.actions" :item="item" />
                  </div>
                </div>
              `,
              props: ['items'],
            },
            'v-list-item': {
              template: '<div class="v-list-item" :data-title="title" :data-href="href" :data-rel="rel">{{ title }}<slot /></div>',
              props: ['title', 'href', 'rel'],
            },
            'v-tooltip': {
              template: '<div class="v-tooltip"><slot name="activator" :props="{}" /><slot /></div>',
            },
            'v-btn': {
              template: '<a class="v-btn" :href="href"><slot /></a>',
              props: ['href'],
            },
          },
        },
      });
    }

    it('getSafeExternalUrl allows http/https URLs and rejects unsafe or invalid values', () => {
      expect(wrapper.vm.getSafeExternalUrl('https://github.com/getwud/wud')).toBe(
        'https://github.com/getwud/wud',
      );
      expect(wrapper.vm.getSafeExternalUrl('  http://gitea.local:3000/org/repo  ')).toBe(
        'http://gitea.local:3000/org/repo',
      );
      expect(wrapper.vm.getSafeExternalUrl('javascript:alert(1)')).toBeUndefined();
      expect(wrapper.vm.getSafeExternalUrl('data:text/html,<h1>x</h1>')).toBeUndefined();
      expect(wrapper.vm.getSafeExternalUrl('ssh://git@github.com/org/repo.git')).toBeUndefined();
      expect(wrapper.vm.getSafeExternalUrl('not-a-url')).toBeUndefined();
      expect(wrapper.vm.getSafeExternalUrl('   ')).toBeUndefined();
      expect(wrapper.vm.getSafeExternalUrl(undefined)).toBeUndefined();
    });

    it('getUpstreamTooltip formats host/path, strips trailing slash, truncates long paths, and falls back safely', () => {
      expect(wrapper.vm.getUpstreamTooltip('https://github.com/getwud/wud/')).toBe(
        'Source code · github.com/getwud/wud',
      );
      expect(wrapper.vm.getUpstreamTooltip('https://example.com/')).toBe(
        'Source code · example.com',
      );
      const longPathUrl =
        'https://gitlab.com/very-long-organization/group/subgroup/deeply-nested-repository-name';
      const tooltip = wrapper.vm.getUpstreamTooltip(longPathUrl);
      expect(tooltip.startsWith('Source code · gitlab.com/')).toBe(true);
      expect(tooltip.endsWith('…')).toBe(true);
      expect(tooltip.replace('Source code · gitlab.com', '').length).toBeLessThanOrEqual(48);
      expect(wrapper.vm.getUpstreamTooltip('javascript:alert(1)')).toBe('Source code');
      expect(wrapper.vm.getUpstreamTooltip(undefined)).toBe('Source code');
    });

    it('renders 1-click source-link-btn in actions slot even when updateAvailable is false, keeps Source code in 3-dot menu, and omits when absent or unsafe', async () => {
      const slotWrapper = mountWithActionSlots();
      slotWrapper.vm.containers = [
        {
          id: 'c-with-source',
          name: 'wud',
          displayName: 'WUD',
          watcher: 'local',
          updateAvailable: false,
          upstreamUrl: 'https://github.com/getwud/wud',
          image: { registry: { name: 'ghcr' }, tag: { value: '9.10.0' } },
        },
        {
          id: 'c-no-source',
          name: 'redis',
          displayName: 'Redis',
          watcher: 'local',
          updateAvailable: false,
          image: { registry: { name: 'hub' }, tag: { value: '7.0' } },
        },
        {
          id: 'c-unsafe-source',
          name: 'bad',
          displayName: 'Bad',
          watcher: 'local',
          updateAvailable: false,
          upstreamUrl: 'javascript:alert(1)',
          image: { registry: { name: 'hub' }, tag: { value: '1.0' } },
        },
      ];
      await slotWrapper.vm.$nextTick();

      const sourceBtns = slotWrapper.findAll('[data-testid="source-link-btn"]');
      expect(sourceBtns).toHaveLength(1);
      expect(sourceBtns[0].attributes('href')).toBe('https://github.com/getwud/wud');
      expect(sourceBtns[0].attributes('target')).toBe('_blank');
      expect(sourceBtns[0].attributes('rel')).toBe('noopener noreferrer');
      expect(sourceBtns[0].attributes('aria-label')).toBe('View source code for WUD');

      const menuSourceItems = slotWrapper.findAll('[data-title="Source code"]');
      expect(menuSourceItems).toHaveLength(1);
      expect(menuSourceItems[0].attributes('data-href')).toBe('https://github.com/getwud/wud');
      expect(menuSourceItems[0].attributes('data-rel')).toBe('noopener noreferrer');
      slotWrapper.unmount();
    });

    it('computes and renders drawer quick-links strip for Source, Release notes/Changelog, and Docs', async () => {
      const slotWrapper = mountWithActionSlots();
      slotWrapper.vm.openContainerDrawer({
        id: 'c-links',
        name: 'wud',
        displayName: 'WUD',
        watcher: 'local',
        updateAvailable: true,
        upstreamUrl: 'https://github.com/getwud/wud',
        changelogUrl: 'https://github.com/getwud/wud/releases',
        documentationUrl: 'https://getwud.github.io/wud/',
        image: { registry: { name: 'ghcr' }, tag: { value: '9.10.0' } },
        result: {
          tag: '9.11.0',
          changelogUrl: 'https://github.com/getwud/wud/releases/tag/9.11.0',
        },
      });
      await slotWrapper.vm.$nextTick();

      expect(slotWrapper.vm.hasSelectedContainerLinks).toBe(true);
      expect(slotWrapper.vm.selectedContainerUpstreamUrl).toBe('https://github.com/getwud/wud');
      expect(slotWrapper.vm.selectedContainerChangelogUrl).toBe(
        'https://github.com/getwud/wud/releases/tag/9.11.0',
      );
      expect(slotWrapper.vm.selectedContainerDocUrl).toBe('https://getwud.github.io/wud/');

      const strip = slotWrapper.find('[data-testid="drawer-quick-links"]');
      expect(strip.exists()).toBe(true);

      const sourceLink = strip.find('[data-testid="drawer-source-link"]');
      expect(sourceLink.exists()).toBe(true);
      expect(sourceLink.attributes('href')).toBe('https://github.com/getwud/wud');
      expect(sourceLink.attributes('target')).toBe('_blank');
      expect(sourceLink.attributes('rel')).toBe('noopener noreferrer');

      const changelogLink = strip.find('[data-testid="drawer-changelog-link"]');
      expect(changelogLink.exists()).toBe(true);
      expect(changelogLink.text()).toContain('Release notes');
      expect(changelogLink.attributes('href')).toBe(
        'https://github.com/getwud/wud/releases/tag/9.11.0',
      );
      expect(changelogLink.attributes('rel')).toBe('noopener noreferrer');

      const docsLink = strip.find('[data-testid="drawer-docs-link"]');
      expect(docsLink.exists()).toBe(true);
      expect(docsLink.text()).toContain('Docs');
      expect(docsLink.attributes('href')).toBe('https://getwud.github.io/wud/');
      expect(docsLink.attributes('rel')).toBe('noopener noreferrer');
      slotWrapper.unmount();
    });

    it('renders Changelog label in drawer quick-links when updateAvailable is false', async () => {
      const slotWrapper = mountWithActionSlots();
      slotWrapper.vm.openContainerDrawer({
        id: 'c-changelog',
        name: 'app',
        displayName: 'App',
        watcher: 'local',
        updateAvailable: false,
        changelogUrl: 'https://github.com/org/app/releases',
        image: { registry: { name: 'ghcr' }, tag: { value: '1.0.0' } },
      });
      await slotWrapper.vm.$nextTick();

      const changelogLink = slotWrapper.find('[data-testid="drawer-changelog-link"]');
      expect(changelogLink.exists()).toBe(true);
      expect(changelogLink.text()).toContain('Changelog');
      expect(changelogLink.attributes('href')).toBe('https://github.com/org/app/releases');
      expect(slotWrapper.find('[data-testid="drawer-source-link"]').exists()).toBe(false);
      expect(slotWrapper.find('[data-testid="drawer-docs-link"]').exists()).toBe(false);
      slotWrapper.unmount();
    });

    it('omits drawer quick-links strip when selected container has no safe external links', async () => {
      const slotWrapper = mountWithActionSlots();
      slotWrapper.vm.openContainerDrawer({
        id: 'c-no-links',
        name: 'bare',
        displayName: 'Bare',
        watcher: 'local',
        updateAvailable: false,
        upstreamUrl: 'javascript:alert(1)',
        image: { registry: { name: 'hub' }, tag: { value: '1.0.0' } },
      });
      await slotWrapper.vm.$nextTick();

      expect(slotWrapper.vm.hasSelectedContainerLinks).toBe(false);
      expect(slotWrapper.find('[data-testid="drawer-quick-links"]').exists()).toBe(false);
      slotWrapper.unmount();
    });
  });
});
