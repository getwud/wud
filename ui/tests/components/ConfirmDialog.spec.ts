import { mount } from '@vue/test-utils';
import ConfirmDialog from '@/components/ConfirmDialog.vue';

describe('ConfirmDialog.vue', () => {
  it('renders title, icon, slot body, and buttons with default props', () => {
    const wrapper = mount(ConfirmDialog, {
      props: {
        modelValue: true,
        title: 'Delete User',
        icon: 'mdi-alert',
        confirmText: 'Delete',
        confirmColor: 'error',
      },
      slots: {
        default: 'Are you sure you want to delete <strong>alice</strong>?',
      },
    });

    expect(wrapper.find('.v-dialog').exists()).toBe(true);
    const cardTitle = wrapper.find('.v-card-title');
    expect(cardTitle.text()).toContain('Delete User');
    expect(cardTitle.classes()).toContain('text-error');
    expect(cardTitle.find('.v-icon').exists()).toBe(true);
    expect(wrapper.find('.v-card-text').html()).toContain('<strong>alice</strong>');

    const buttons = wrapper.findAll('.v-btn');
    expect(buttons).toHaveLength(2);
    expect(buttons[0].text()).toBe('Cancel');
    expect(buttons[1].text()).toBe('Delete');
  });

  it('omits icon when icon prop is not provided', () => {
    const wrapper = mount(ConfirmDialog, {
      props: {
        modelValue: true,
        title: 'Confirm Action',
      },
    });

    expect(wrapper.find('.v-card-title .v-icon').exists()).toBe(false);
  });

  it('emits update:modelValue false when cancel button is clicked', async () => {
    const wrapper = mount(ConfirmDialog, {
      props: {
        modelValue: true,
        title: 'Revoke Token',
        confirmText: 'Revoke',
        cancelText: 'Keep',
      },
    });

    const cancelBtn = wrapper.findAll('.v-btn')[0];
    expect(cancelBtn.text()).toBe('Keep');
    await cancelBtn.trigger('click');

    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
    expect(wrapper.emitted('confirm')).toBeFalsy();
  });

  it('emits confirm when confirm button is clicked', async () => {
    const wrapper = mount(ConfirmDialog, {
      props: {
        modelValue: true,
        title: 'Sign Out Other Sessions',
        icon: 'mdi-logout-variant',
        confirmText: 'Sign Out Others',
        confirmColor: 'warning',
        maxWidth: 420,
      },
    });

    expect(wrapper.find('.v-card-title').classes()).toContain('text-warning');
    const confirmBtn = wrapper.findAll('.v-btn')[1];
    expect(confirmBtn.text()).toBe('Sign Out Others');
    await confirmBtn.trigger('click');

    expect(wrapper.emitted('confirm')).toHaveLength(1);
    expect(wrapper.emitted('update:modelValue')).toBeFalsy();
  });
});
