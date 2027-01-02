import { mount } from '@vue/test-utils';
import ContainerSnoozeDialog from '@/components/ContainerSnoozeDialog.vue';
import { snoozeContainer } from '@/services/container';

vi.mock('@/services/container', () => ({
  snoozeContainer: vi.fn(),
}));

const baseContainer = {
  id: 'c-1',
  name: 'nginx',
  displayName: 'Nginx',
  updateKind: { remoteValue: '1.28.0' },
  result: { tag: '1.28.0', digest: 'sha256:abcdef' },
};

function mountDialog(props: Record<string, unknown> = {}, eventBusEmit = vi.fn()) {
  return mount(ContainerSnoozeDialog, {
    props: {
      modelValue: true,
      container: baseContainer,
      ...props,
    },
    global: {
      mocks: {
        $eventBus: { emit: eventBusEmit },
      },
      stubs: {
        'v-dialog': {
          props: ['modelValue'],
          template: '<div class="v-dialog-stub" v-if="modelValue"><slot /></div>',
        },
        'v-radio-group': {
          props: ['modelValue'],
          emits: ['update:modelValue'],
          template: '<div class="v-radio-group-stub"><slot /></div>',
        },
        'v-radio': {
          props: ['label', 'value'],
          template: '<div class="v-radio-stub" :data-value="value">{{ label }}</div>',
        },
      },
    },
  });
}

describe('ContainerSnoozeDialog.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders container displayName (or name fallback) and duration options', () => {
    const wrapper = mountDialog();
    expect(wrapper.text()).toContain('Snooze update');
    expect(wrapper.text()).toContain('Nginx');
    expect(wrapper.text()).toContain('Until next version');
    expect(wrapper.text()).toContain('For 1 day');
    expect(wrapper.text()).toContain('For 1 week');
    expect(wrapper.text()).toContain('For 1 month');
    wrapper.unmount();

    const fallbackWrapper = mountDialog({
      container: { id: 'c-2', name: 'raw-name' },
    });
    expect(fallbackWrapper.text()).toContain('raw-name');
    fallbackWrapper.unmount();
  });

  it('resets snoozeDuration to indefinitely when reopened', async () => {
    const wrapper = mountDialog({ modelValue: false });
    await wrapper.setData({ snoozeDuration: '1_week' });
    expect(wrapper.vm.snoozeDuration).toBe('1_week');

    await wrapper.setProps({ modelValue: true });
    expect(wrapper.vm.snoozeDuration).toBe('indefinitely');
    wrapper.unmount();
  });

  it('snoozes indefinitely and emits snoozed + update:modelValue(false) + notify', async () => {
    const updated = {
      ...baseContainer,
      snoozedVersion: '1.28.0',
      isSnoozed: true,
      updateAvailable: false,
    };
    (snoozeContainer as ReturnType<typeof vi.fn>).mockResolvedValue(updated);
    const emitSpy = vi.fn();
    const wrapper = mountDialog({}, emitSpy);

    await wrapper.vm.executeSnooze();

    expect(snoozeContainer).toHaveBeenCalledWith('c-1', {
      version: '1.28.0',
      until: undefined,
    });
    expect(wrapper.emitted('snoozed')).toEqual([[updated]]);
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
    expect(emitSpy).toHaveBeenCalledWith('notify', 'Update snoozed successfully');
    expect(wrapper.vm.loading).toBe(false);
    wrapper.unmount();
  });

  it.each([
    ['1_day', 24 * 60 * 60 * 1000],
    ['1_week', 7 * 24 * 60 * 60 * 1000],
    ['1_month', 30 * 24 * 60 * 60 * 1000],
  ] as const)('computes until timestamp for %s duration', async (duration, deltaMs) => {
    (snoozeContainer as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...baseContainer,
      isSnoozed: true,
    });
    const wrapper = mountDialog();
    await wrapper.setData({ snoozeDuration: duration });

    const before = Date.now();
    await wrapper.vm.executeSnooze();
    const after = Date.now();

    const [, payload] = (snoozeContainer as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(payload.version).toBe('1.28.0');
    expect(payload.until).toBeGreaterThanOrEqual(before + deltaMs);
    expect(payload.until).toBeLessThanOrEqual(after + deltaMs);
    wrapper.unmount();
  });

  it('falls back to result.tag and result.digest when updateKind.remoteValue is absent', async () => {
    (snoozeContainer as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'c-tag' });

    const tagWrapper = mountDialog({
      container: { id: 'c-tag', name: 'app', result: { tag: '2.0.0' } },
    });
    await tagWrapper.vm.executeSnooze();
    expect(snoozeContainer).toHaveBeenCalledWith('c-tag', {
      version: '2.0.0',
      until: undefined,
    });
    tagWrapper.unmount();

    (snoozeContainer as ReturnType<typeof vi.fn>).mockClear();
    const digestWrapper = mountDialog({
      container: { id: 'c-digest', name: 'app', result: { digest: 'sha256:1234' } },
    });
    await digestWrapper.vm.executeSnooze();
    expect(snoozeContainer).toHaveBeenCalledWith('c-digest', {
      version: 'sha256:1234',
      until: undefined,
    });
    digestWrapper.unmount();
  });

  it('emits error notification when snoozeContainer fails', async () => {
    (snoozeContainer as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network error'));
    const emitSpy = vi.fn();
    const wrapper = mountDialog({}, emitSpy);

    await wrapper.vm.executeSnooze();

    expect(emitSpy).toHaveBeenCalledWith(
      'notify',
      'Failed to snooze update (Network error)',
      'error',
    );
    expect(wrapper.emitted('snoozed')).toBeUndefined();
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    expect(wrapper.vm.loading).toBe(false);
    wrapper.unmount();
  });

  it('does nothing if executeSnooze is called without a container', async () => {
    const wrapper = mountDialog({ container: null });
    await wrapper.vm.executeSnooze();
    expect(snoozeContainer).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('emits update:modelValue(false) when Cancel is clicked', async () => {
    const wrapper = mountDialog();
    const cancelBtn = wrapper.findAll('button').find((b) => b.text().includes('Cancel'));
    expect(cancelBtn).toBeDefined();
    await cancelBtn!.trigger('click');
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
    wrapper.unmount();
  });
});
