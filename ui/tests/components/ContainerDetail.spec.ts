import { mount } from '@vue/test-utils';
import ContainerDetail from '@/components/ContainerDetail.vue';
import * as clipboardService from '@/services/clipboard';

vi.mock('@/services/clipboard');

describe('ContainerDetail', () => {
  let wrapper: any;

  const baseContainer = {
    id: 'c123456789',
    name: 'test-container',
    status: 'running',
    watcher: 'local',
  };

  afterEach(() => {
    if (wrapper) {
      wrapper.unmount();
    }
    vi.clearAllMocks();
  });

  it('renders basic container properties', () => {
    wrapper = mount(ContainerDetail, {
      props: {
        container: baseContainer,
      },
    });

    expect(wrapper.text()).toContain('c123456789');
    expect(wrapper.text()).toContain('test-container');
    expect(wrapper.text()).toContain('running');
    expect(wrapper.text()).toContain('local');
  });

  it('renders official badge when container.isOfficial is true', () => {
    wrapper = mount(ContainerDetail, {
      props: {
        container: {
          ...baseContainer,
          isOfficial: true,
        },
      },
    });

    expect(wrapper.text()).toContain('Official');
    expect(wrapper.text()).toContain('Official Docker Image');
  });

  it('does not render official badge when container.isOfficial is false or omitted', () => {
    wrapper = mount(ContainerDetail, {
      props: {
        container: {
          ...baseContainer,
          isOfficial: false,
        },
      },
    });

    expect(wrapper.text()).not.toContain('Official Docker Image');
  });

  it('renders documentationUrl, changelogUrl, and upstreamUrl links', () => {
    wrapper = mount(ContainerDetail, {
      props: {
        container: {
          ...baseContainer,
          documentationUrl: 'https://docs.example.com',
          changelogUrl: 'https://github.com/example/app/releases',
          upstreamUrl: 'https://github.com/example/app',
        },
      },
    });

    expect(wrapper.text()).toContain('Documentation');
    expect(wrapper.text()).toContain('https://docs.example.com');
    expect(wrapper.text()).toContain('Changelog');
    expect(wrapper.text()).toContain('https://github.com/example/app/releases');
    expect(wrapper.text()).toContain('Source Code');
    expect(wrapper.text()).toContain('https://github.com/example/app');

    const externalLinks = wrapper.findAll('a[target="_blank"]');
    expect(externalLinks).toHaveLength(3);
    externalLinks.forEach((link: any) => {
      expect(link.attributes('rel')).toBe('noopener noreferrer');
      expect(link.classes()).toContain('text-break');
    });
  });

  it('renders Release notes with candidate changelogUrl when updateAvailable is true', () => {
    wrapper = mount(ContainerDetail, {
      props: {
        container: {
          ...baseContainer,
          updateAvailable: true,
          changelogUrl: 'https://github.com/example/app/releases',
          result: {
            tag: '2.0.0',
            changelogUrl: 'https://github.com/example/app/releases/tag/v2.0.0',
          },
        },
      },
    });

    expect(wrapper.text()).toContain('Release notes');
    expect(wrapper.text()).toContain('https://github.com/example/app/releases/tag/v2.0.0');
  });

  it('does not render legacy link or linkTemplate', () => {
    wrapper = mount(ContainerDetail, {
      props: {
        container: {
          ...baseContainer,
          documentationUrl: 'https://docs.example.com',
          upstreamUrl: 'https://github.com/example/app',
          link: 'https://custom-portal.example.com',
          linkTemplate: 'https://example.com/${tag}',
        },
      },
    });

    const listTitles = wrapper.findAll('.v-list-item-title').map((el: any) => el.text());
    expect(listTitles).toContain('Documentation');
    expect(listTitles).toContain('Source Code');
    expect(listTitles).not.toContain('Link');
    expect(listTitles).not.toContain('Link template');
  });

  it('calls copyAndNotify when copy button is clicked', async () => {
    (clipboardService.copyAndNotify as ReturnType<typeof vi.fn>).mockResolvedValue(true);

    wrapper = mount(ContainerDetail, {
      props: {
        container: baseContainer,
      },
    });

    await wrapper.vm.copyToClipboard('container id', 'c123456789');
    expect(clipboardService.copyAndNotify).toHaveBeenCalledWith(
      expect.anything(),
      'container id',
      'c123456789',
    );
  });

  it('does not render unsafe javascript: URLs as href links', () => {
    wrapper = mount(ContainerDetail, {
      props: {
        container: {
          ...baseContainer,
          updateAvailable: true,
          documentationUrl: 'javascript:alert(1)',
          changelogUrl: 'data:text/html,<script>alert(1)</script>',
          upstreamUrl: 'vbscript:msgbox(1)',
          result: {
            changelogUrl: 'javascript:alert(2)',
          },
        },
      },
    });

    const hrefs = wrapper
      .findAll('a')
      .map((a: any) => a.attributes('href'))
      .filter(Boolean);
    expect(hrefs.some((href: string) => href.startsWith('javascript:'))).toBe(false);
    expect(hrefs.some((href: string) => href.startsWith('data:'))).toBe(false);
    expect(hrefs.some((href: string) => href.startsWith('vbscript:'))).toBe(false);
  });
});
