import { copyAndNotify, copyToClipboard } from '@/services/clipboard';

describe('clipboard service', () => {
  const originalClipboard = navigator.clipboard;
  const originalExecCommand = document.execCommand;

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: originalClipboard,
      configurable: true,
      writable: true,
    });
    document.execCommand = originalExecCommand;
    vi.restoreAllMocks();
  });

  it('copies using navigator.clipboard when available and working', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
      writable: true,
    });

    const result = await copyToClipboard('test value');
    expect(result).toBe(true);
    expect(writeTextMock).toHaveBeenCalledWith('test value');
  });

  it('converts null/undefined values to empty string', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
      writable: true,
    });

    const result = await copyToClipboard(null as any);
    expect(result).toBe(true);
    expect(writeTextMock).toHaveBeenCalledWith('');
  });

  it('falls back to document.execCommand when navigator.clipboard is undefined (non-secure context)', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    const execCommandMock = vi.fn().mockReturnValue(true);
    document.execCommand = execCommandMock;

    const result = await copyToClipboard('fallback value');
    expect(result).toBe(true);
    expect(execCommandMock).toHaveBeenCalledWith('copy');
  });

  it('falls back to document.execCommand when navigator.clipboard.writeText rejects (e.g. Wayland / permissions)', async () => {
    const writeTextMock = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
      writable: true,
    });

    const execCommandMock = vi.fn().mockReturnValue(true);
    document.execCommand = execCommandMock;

    const result = await copyToClipboard('wayland value');
    expect(result).toBe(true);
    expect(writeTextMock).toHaveBeenCalledWith('wayland value');
    expect(execCommandMock).toHaveBeenCalledWith('copy');
  });

  it('returns false when both navigator.clipboard and execCommand fail', async () => {
    const writeTextMock = vi.fn().mockRejectedValue(new Error('Permission denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
      writable: true,
    });

    const execCommandMock = vi.fn().mockReturnValue(false);
    document.execCommand = execCommandMock;

    const result = await copyToClipboard('failed value');
    expect(result).toBe(false);
  });

  it('returns false when document.execCommand throws an exception', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    document.execCommand = vi.fn().mockImplementation(() => {
      throw new Error('execCommand error');
    });

    const result = await copyToClipboard('error value');
    expect(result).toBe(false);
  });

  describe('copyAndNotify', () => {
    it('copies string values and emits default success notification', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: writeTextMock },
        configurable: true,
        writable: true,
      });
      const emit = vi.fn();

      const copied = await copyAndNotify({ emit }, 'container id', 'c123');
      expect(copied).toBe(true);
      expect(writeTextMock).toHaveBeenCalledWith('c123');
      expect(emit).toHaveBeenCalledWith('notify', 'container id copied to clipboard');
    });

    it('serializes object values as pretty-printed JSON and converts null/undefined to empty string', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: writeTextMock },
        configurable: true,
        writable: true,
      });
      const emit = vi.fn();

      await copyAndNotify({ emit }, 'config', { a: 1 });
      expect(writeTextMock).toHaveBeenCalledWith(JSON.stringify({ a: 1 }, null, 2));

      await copyAndNotify({ emit }, 'empty', null);
      expect(writeTextMock).toHaveBeenCalledWith('');
    });

    it('supports custom successMessage and successLevel', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: writeTextMock },
        configurable: true,
        writable: true,
      });
      const emit = vi.fn();

      const copied = await copyAndNotify(
        { emit },
        '',
        'secret-token',
        'Token copied to clipboard',
        'success',
      );
      expect(copied).toBe(true);
      expect(emit).toHaveBeenCalledWith('notify', 'Token copied to clipboard', 'success');
    });

    it('emits warning notification with label when copy fails', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      document.execCommand = vi.fn().mockReturnValue(false);
      const emit = vi.fn();

      const copied = await copyAndNotify({ emit }, 'image digest', 'sha256:abc');
      expect(copied).toBe(false);
      expect(emit).toHaveBeenCalledWith(
        'notify',
        'Unable to copy image digest to clipboard',
        'warning',
      );
    });

    it('emits generic warning notification when copy fails and label is empty', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      document.execCommand = vi.fn().mockReturnValue(false);
      const emit = vi.fn();

      const copied = await copyAndNotify({ emit }, '', 'secret-token', 'Token copied to clipboard', 'success');
      expect(copied).toBe(false);
      expect(emit).toHaveBeenCalledWith('notify', 'Unable to copy to clipboard', 'warning');
    });

    it('safely handles missing eventBus', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: writeTextMock },
        configurable: true,
        writable: true,
      });

      const copied = await copyAndNotify(undefined, 'port', 3000);
      expect(copied).toBe(true);
      expect(writeTextMock).toHaveBeenCalledWith('3000');
    });
  });
});
