import { mount } from '@vue/test-utils';
import ConfigurationParamsList from '@/components/ConfigurationParamsList.vue';

describe('ConfigurationParamsList.vue', () => {
  it('renders boolean, empty, object/array, and scalar values', () => {
    const wrapper = mount(ConfigurationParamsList, {
      props: {
        items: [
          { key: 'boolTrue', value: true },
          { key: 'boolFalse', value: false },
          { key: 'emptyNull', value: null },
          { key: 'emptyUndef', value: undefined },
          { key: 'emptyStr', value: '' },
          { key: 'emptyObj', value: {} },
          { key: 'listVal', value: ['a', 'b'] },
          { key: 'numVal', value: 3000 },
          { key: 'strVal', value: 'https://example.com' },
        ],
      },
    });

    const text = wrapper.text();
    expect(text).toContain('boolTrue');
    expect(text).toContain('true');
    expect(text).toContain('boolFalse');
    expect(text).toContain('false');
    expect(text).toContain('<empty>');
    expect(text).toContain('3000');
    expect(text).toContain('https://example.com');

    const pre = wrapper.find('pre');
    expect(pre.exists()).toBe(true);
    expect(pre.text()).toContain('"a"');
    expect(pre.text()).toContain('"b"');

    // 9 items -> 8 dividers
    expect(wrapper.findAll('.v-divider')).toHaveLength(8);
  });

  it('emits copy event with key and value when copy button is clicked', async () => {
    const wrapper = mount(ConfigurationParamsList, {
      props: {
        items: [
          { key: 'port', value: 3000 },
          { key: 'host', value: 'localhost' },
        ],
      },
      global: {
        stubs: {
          'v-btn': {
            template:
              '<button class="v-btn" @click="$emit(\'click\', $event)"><slot /></button>',
            emits: ['click'],
          },
        },
      },
    });

    const buttons = wrapper.findAll('button[title="Copy value"]');
    expect(buttons).toHaveLength(2);

    await buttons[0].trigger('click');
    expect(wrapper.emitted('copy')).toEqual([['port', 3000]]);

    await buttons[1].trigger('click');
    expect(wrapper.emitted('copy')).toEqual([
      ['port', 3000],
      ['host', 'localhost'],
    ]);
  });

  it('renders default empty state when items array is empty', () => {
    const wrapper = mount(ConfigurationParamsList, {
      props: {
        items: [],
      },
    });

    expect(wrapper.text()).toContain('Default configuration');
    expect(wrapper.text()).toContain('No custom parameters set');
  });

  it('renders custom empty state props and omits subtitle when empty', () => {
    const wrapper = mount(ConfigurationParamsList, {
      props: {
        items: [],
        emptyIcon: 'mdi-connection',
        emptyTitle: 'No matching parameters',
        emptySubtitle: '',
      },
    });

    expect(wrapper.text()).toContain('No matching parameters');
    expect(wrapper.text()).not.toContain('Default configuration');
    expect(wrapper.text()).not.toContain('No custom parameters set');
  });
});
