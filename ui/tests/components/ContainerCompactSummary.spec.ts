import { mount } from '@vue/test-utils';
import ContainerCompactSummary from '@/components/ContainerCompactSummary.vue';
import { formatCurrentVersion, formatNewVersion } from '@/services/version';

describe('ContainerCompactSummary', () => {
  const container = {
    image: { tag: { value: '1.2.3' } },
    result: { tag: '1.2.4' },
    updateKind: { kind: 'tag' },
  };

  it('shows both versions with their container name and opens details', async () => {
    const wrapper = mount(ContainerCompactSummary, {
      props: {
        name: 'Web server',
        installed: formatCurrentVersion(container),
        available: formatNewVersion(container),
      },
    });
    const button = wrapper.get('button');
    expect(button.text()).toContain('Web server');
    expect(button.text()).toContain('Installed: 1.2.3');
    expect(button.text()).toContain('→');
    expect(button.text()).toContain('Available: 1.2.4');
    await button.trigger('click');
    expect(wrapper.emitted('open')).toHaveLength(1);
    wrapper.unmount();
  });

  it('expands metadata independently of the container button', async () => {
    const name = 'web-' + 'a'.repeat(60);
    const wrapper = mount(ContainerCompactSummary, {
      props: { name, installed: formatCurrentVersion(container), watcher: 'local' },
    });
    expect(wrapper.get('button').text()).toContain(name);
    const summary = wrapper.get('summary');
    expect(summary.attributes('aria-label')).toBe(`Details for ${name}`);
    await summary.trigger('click');
    expect(wrapper.get('details').element.open).toBe(true);
    expect(wrapper.emitted('open')).toBeUndefined();
    wrapper.unmount();
  });

  it('keeps the full installed and available labels in separate wrapping text runs', () => {
    const installedTag = '5.1.4-r0-ls431-' + 'a'.repeat(80);
    const updateVersion = '5.1.5-r0-ls432-' + 'b'.repeat(80);
    const wrapper = mount(ContainerCompactSummary, {
      props: {
        name: 'qBittorrent',
        installed: formatCurrentVersion({ image: { tag: { value: installedTag }, version: '5.1.4' } }),
        available: formatNewVersion({
          image: { tag: { value: installedTag } },
          result: { version: updateVersion, digest: 'sha256:abcdef' },
          updateKind: { kind: 'digest' },
        }),
      },
    });

    const [installedLabel, availableLabel] = wrapper.findAll('.version-label');
    expect(installedLabel.text()).toBe(`Installed: ${installedTag}`);
    expect(availableLabel.text()).toBe(`Available: ${updateVersion} (sha256:abcdef)`);
    wrapper.unmount();
  });

  it('shows a distinct installed version annotation on a floating tag', () => {
    const wrapper = mount(ContainerCompactSummary, {
      props: {
        name: 'Web server',
        installed: formatCurrentVersion({ image: { tag: { value: 'stable' }, version: '2026.11.2' } }),
      },
    });
    expect(wrapper.get('.version-label').text()).toBe('Installed: stable (2026.11.2)');
    wrapper.unmount();
  });

  it('discloses metadata and release history without opening the drawer', async () => {
    const wrapper = mount(ContainerCompactSummary, {
      props: {
        name: 'Web server',
        installed: formatCurrentVersion(container),
        available: {
          ...formatNewVersion(container),
          isRebuild: true,
          fullDigest: 'sha256:abcdef',
        },
        watcher: 'local',
        registry: 'hub',
        stack: 'networking',
        upstream: { name: 'example/web', tag: 'stable' },
        releaseNotes: 'https://example.com/releases',
      },
    });
    const details = wrapper.get('details');
    expect(details.attributes('open')).toBeUndefined();
    expect(details.text()).toContain('Watcherlocal');
    expect(details.text()).toContain('Registryhub');
    expect(details.text()).toContain('Stacknetworking');
    expect(details.text()).toContain('example/web:stable');
    expect(details.text()).toContain('Same version rebuilt');
    expect(details.text()).toContain('sha256:abcdef');
    expect(details.get('a').attributes('href')).toBe('https://example.com/releases');
    await details.get('summary').trigger('click');
    expect(wrapper.emitted('open')).toBeUndefined();
    wrapper.unmount();
  });

  it('shows status instead of an available version when there is no update', () => {
    const wrapper = mount(ContainerCompactSummary, {
      props: {
        name: 'Web server',
        installed: formatCurrentVersion(container),
        status: { label: 'Up to date' },
      },
    });
    expect(wrapper.text()).toContain('Up to date');
    expect(wrapper.text()).not.toContain('→');
    expect(wrapper.find('details').exists()).toBe(false);
    wrapper.unmount();
  });

  it('shows a failed check next to a known update', async () => {
    const wrapper = mount(ContainerCompactSummary, {
      props: {
        name: 'Web server',
        installed: formatCurrentVersion(container),
        available: formatNewVersion(container),
        checkFailed: true,
      },
    });
    expect(wrapper.text()).toContain('Available: ');
    expect(wrapper.text()).toContain('Check failed');
    await wrapper.setProps({ available: undefined });
    expect(wrapper.text()).toContain('Check failed');
    await wrapper.setProps({ checkFailed: false });
    expect(wrapper.text()).not.toContain('Check failed');
    wrapper.unmount();
  });
});
