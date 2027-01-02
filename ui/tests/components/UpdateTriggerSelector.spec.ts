import { mount } from '@vue/test-utils';
import UpdateTriggerSelector from '@/components/UpdateTriggerSelector.vue';

describe('UpdateTriggerSelector.vue', () => {
  const dockerTrigger = { id: 'docker.local', type: 'docker', name: 'local' };
  const composeTrigger = { id: 'dockercompose.main', type: 'dockercompose', name: 'main' };

  it('renders loading state when loading is true', () => {
    const wrapper = mount(UpdateTriggerSelector, {
      props: {
        triggers: [],
        loading: true,
      },
    });

    expect(wrapper.text()).toContain('Loading triggers...');
    expect(wrapper.find('.v-alert').exists()).toBe(false);
    expect(wrapper.find('.v-select').exists()).toBe(false);
  });

  it('renders custom loading text when provided', () => {
    const wrapper = mount(UpdateTriggerSelector, {
      props: {
        triggers: [],
        loading: true,
        loadingText: 'Fetching triggers...',
      },
    });

    expect(wrapper.text()).toContain('Fetching triggers...');
  });

  it('renders empty-state warning alert when no triggers are available', () => {
    const wrapper = mount(UpdateTriggerSelector, {
      props: {
        triggers: [],
        loading: false,
        emptyMessage: 'No command trigger is configured.',
      },
    });

    expect(wrapper.find('.v-alert').exists()).toBe(true);
    expect(wrapper.text()).toContain('No command trigger is configured.');
    expect(wrapper.find('.v-select').exists()).toBe(false);
  });

  it('renders custom empty slot content when provided', () => {
    const wrapper = mount(UpdateTriggerSelector, {
      props: {
        triggers: [],
      },
      slots: {
        empty: 'Custom empty warning',
      },
    });

    expect(wrapper.find('.v-alert').exists()).toBe(true);
    expect(wrapper.text()).toContain('Custom empty warning');
  });

  it('renders single-trigger card without v-select when exactly 1 trigger is provided', () => {
    const wrapper = mount(UpdateTriggerSelector, {
      props: {
        triggers: [dockerTrigger],
        modelValue: 'docker.local',
      },
    });

    expect(wrapper.find('.v-select').exists()).toBe(false);
    expect(wrapper.text()).toContain('Target trigger');
    expect(wrapper.text()).toContain('docker (local)');
    expect(wrapper.find('.v-chip').text()).toBe('docker');
  });

  it('renders v-select with formatted options and emits update:modelValue when multiple triggers exist', async () => {
    const wrapper = mount(UpdateTriggerSelector, {
      props: {
        triggers: [dockerTrigger, composeTrigger],
        modelValue: 'docker.local',
      },
    });

    const select = wrapper.find('.v-select');
    expect(select.exists()).toBe(true);
    const options = select.findAll('option');
    expect(options).toHaveLength(2);
    expect(options[0].text()).toBe('docker (local)');
    expect(options[0].attributes('value')).toBe('docker.local');
    expect(options[1].text()).toBe('dockercompose (main)');
    expect(options[1].attributes('value')).toBe('dockercompose.main');

    await select.setValue('dockercompose.main');
    expect(wrapper.emitted('update:modelValue')).toEqual([['dockercompose.main']]);
  });
});
