import { mount } from '@vue/test-utils';
import ContainerDetailDrawer from '@/components/ContainerDetailDrawer.vue';

const baseContainer = {
  id: 'c-1',
  name: 'wud',
  displayName: 'WUD',
  displayIcon: 'mdi:docker',
  watcher: 'local',
  stack: 'infra',
  upstreamUrl: 'https://github.com/getwud/wud',
  changelogUrl: 'https://github.com/getwud/wud/releases',
  documentationUrl: 'https://getwud.github.io/wud/',
  updateAvailable: true,
  image: {
    registry: { name: 'ghcr' },
    tag: { value: '9.10.0', semver: true },
  },
  result: {
    tag: '9.11.0',
    changelogUrl: 'https://github.com/getwud/wud/releases/tag/9.11.0',
  },
};

function mountDrawer(props: Record<string, unknown> = {}) {
  return mount(ContainerDetailDrawer, {
    props: {
      modelValue: true,
      container: baseContainer,
      tab: 'update',
      compact: false,
      width: 640,
      canWrite: true,
      deleteEnabled: true,
      ...props,
    },
    global: {
      stubs: {
        'v-navigation-drawer': {
          name: 'VNavigationDrawer',
          props: ['modelValue', 'width', 'location', 'temporary'],
          template: '<div class="v-navigation-drawer-stub"><slot /></div>',
        },
        'v-tooltip': {
          template: '<div class="v-tooltip-stub"><slot name="activator" :props="{}" /><slot /></div>',
        },
        'container-update': {
          name: 'ContainerUpdate',
          emits: ['override-cooldown'],
          template: '<div class="container-update-stub" />',
        },
        'container-triggers': true,
        'container-image': true,
        'container-detail': true,
        'container-error': true,
      },
    },
  });
}

describe('ContainerDetailDrawer.vue', () => {
  it('renders header metadata, stack, and quick-links strip when container has safe URLs', () => {
    const wrapper = mountDrawer();

    expect(wrapper.get('.detail-wording .text-title-medium').text()).toBe('WUD');
    expect(wrapper.get('.detail-wording .text-body-small').text()).toContain('ghcr');
    expect(wrapper.get('.detail-wording .text-body-small').text()).toContain('local');
    expect(wrapper.get('.detail-wording .text-body-small').text()).toContain('infra');

    const strip = wrapper.get('[data-testid="drawer-quick-links"]');
    const sourceLink = strip.get('[data-testid="drawer-source-link"]');
    expect(sourceLink.attributes('href')).toBe('https://github.com/getwud/wud');
    expect(sourceLink.attributes('target')).toBe('_blank');
    expect(sourceLink.attributes('rel')).toBe('noopener noreferrer');

    const changelogLink = strip.get('[data-testid="drawer-changelog-link"]');
    expect(changelogLink.text()).toContain('Release notes');
    expect(changelogLink.attributes('href')).toBe(
      'https://github.com/getwud/wud/releases/tag/9.11.0',
    );

    const docsLink = strip.get('[data-testid="drawer-docs-link"]');
    expect(docsLink.text()).toContain('Docs');
    expect(docsLink.attributes('href')).toBe('https://getwud.github.io/wud/');

    wrapper.unmount();
  });

  it('uses Changelog label when updateAvailable is false and omits unsafe/missing links', () => {
    const wrapper = mountDrawer({
      container: {
        id: 'c-2',
        name: 'app',
        displayName: 'App',
        watcher: 'local',
        updateAvailable: false,
        upstreamUrl: 'javascript:alert(1)',
        changelogUrl: 'https://github.com/org/app/releases',
        image: { registry: { name: 'hub' } },
      },
    });

    expect(wrapper.find('[data-testid="drawer-source-link"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="drawer-docs-link"]').exists()).toBe(false);
    const changelogLink = wrapper.get('[data-testid="drawer-changelog-link"]');
    expect(changelogLink.text()).toContain('Changelog');
    expect(changelogLink.attributes('href')).toBe('https://github.com/org/app/releases');
    wrapper.unmount();

    const noLinksWrapper = mountDrawer({
      container: {
        id: 'c-3',
        name: 'bare',
        watcher: 'local',
        upstreamUrl: 'javascript:alert(1)',
      },
    });
    expect(noLinksWrapper.vm.hasLinks).toBe(false);
    expect(noLinksWrapper.find('[data-testid="drawer-quick-links"]').exists()).toBe(false);
    noLinksWrapper.unmount();
  });

  it('emits update, snooze, unsnooze, delete, and update:modelValue(false) from toolbar actions', async () => {
    const wrapper = mountDrawer({
      container: {
        ...baseContainer,
        isSnoozed: true,
        snoozedVersion: '9.11.0',
      },
    });

    await wrapper.get('[title="Update container"]').trigger('click');
    expect(wrapper.emitted('update')).toEqual([[expect.objectContaining({ id: 'c-1' })]]);

    await wrapper.get('[title="Snooze update"]').trigger('click');
    expect(wrapper.emitted('snooze')).toEqual([[expect.objectContaining({ id: 'c-1' })]]);

    await wrapper.get('[title="Unsnooze update"]').trigger('click');
    expect(wrapper.emitted('unsnooze')).toEqual([[expect.objectContaining({ id: 'c-1' })]]);

    await wrapper.get('[title="Delete container"]').trigger('click');
    expect(wrapper.emitted('delete')).toEqual([[expect.objectContaining({ id: 'c-1' })]]);

    await wrapper.get('[title="Close details"]').trigger('click');
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);

    wrapper.unmount();
  });

  it('hides mutating action buttons when canWrite is false and delete when deleteEnabled is false', () => {
    const roWrapper = mountDrawer({ canWrite: false, deleteEnabled: true });
    expect(roWrapper.find('[title="Update container"]').exists()).toBe(false);
    expect(roWrapper.find('[title="Snooze update"]').exists()).toBe(false);
    expect(roWrapper.find('[title="Delete container"]').exists()).toBe(false);
    expect(roWrapper.find('[title="Close details"]').exists()).toBe(true);
    roWrapper.unmount();

    const noDeleteWrapper = mountDrawer({ canWrite: true, deleteEnabled: false });
    expect(noDeleteWrapper.find('[title="Update container"]').exists()).toBe(true);
    expect(noDeleteWrapper.find('[title="Delete container"]').exists()).toBe(false);
    noDeleteWrapper.unmount();
  });

  it('applies compact-detail-drawer class and disables heading truncation when compact is true', () => {
    const compactWrapper = mountDrawer({ compact: true, width: 320 });
    expect(compactWrapper.classes()).toContain('compact-detail-drawer');
    expect(compactWrapper.get('.detail-icon').classes()).not.toContain('mr-3');
    expect(compactWrapper.get('.detail-wording').classes()).not.toContain('text-truncate');
    expect(compactWrapper.findComponent({ name: 'VNavigationDrawer' }).props('width')).toBe(320);
    compactWrapper.unmount();

    const desktopWrapper = mountDrawer({ compact: false, width: 640 });
    expect(desktopWrapper.classes()).not.toContain('compact-detail-drawer');
    expect(desktopWrapper.get('.detail-icon').classes()).toContain('mr-3');
    expect(desktopWrapper.get('.detail-wording').classes()).toContain('text-truncate');
    desktopWrapper.unmount();
  });

  it('renders error tab only when container has an error and forwards override-cooldown', async () => {
    const withoutError = mountDrawer();
    expect(withoutError.text()).not.toContain('Error');
    withoutError.unmount();

    const withError = mountDrawer({
      container: {
        ...baseContainer,
        isCoolingDown: true,
        error: { message: 'Registry timeout' },
      },
    });
    expect(withError.text()).toContain('Error');
    expect(withError.find('[title="Override cooldown and update"]').exists()).toBe(true);

    withError.findComponent({ name: 'ContainerUpdate' }).vm.$emit('override-cooldown');
    await withError.vm.$nextTick();
    expect(withError.emitted('update')).toHaveLength(1);
    withError.unmount();
  });

  it('renders empty drawer body when container is null', () => {
    const wrapper = mountDrawer({ container: null });
    expect(wrapper.find('.detail-shell').exists()).toBe(false);
    expect(wrapper.vm.hasLinks).toBe(false);
    wrapper.unmount();
  });
});
