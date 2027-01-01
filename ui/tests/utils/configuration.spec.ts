import {
  flattenConfiguration,
  loadConfigurationRoute,
  sortConfigurationItems,
  type ConfigurationResourceItem,
  type ConfigurationRouteVm,
} from '@/utils/configuration';

describe('flattenConfiguration', () => {
  it('returns an empty array for null, undefined, primitives, arrays, or empty objects', () => {
    expect(flattenConfiguration(null)).toEqual([]);
    expect(flattenConfiguration(undefined)).toEqual([]);
    expect(flattenConfiguration('string')).toEqual([]);
    expect(flattenConfiguration(42)).toEqual([]);
    expect(flattenConfiguration(true)).toEqual([]);
    expect(flattenConfiguration(['a', 'b'])).toEqual([]);
    expect(flattenConfiguration({})).toEqual([]);
  });

  it('flattens scalar values and sorts keys alphabetically', () => {
    const result = flattenConfiguration({
      zebra: 'last',
      alpha: 123,
      enabled: true,
      disabled: false,
      emptyStr: '',
      nullVal: null,
      undefVal: undefined,
    });

    expect(result).toEqual([
      { key: 'alpha', value: 123 },
      { key: 'disabled', value: false },
      { key: 'emptyStr', value: '' },
      { key: 'enabled', value: true },
      { key: 'nullVal', value: null },
      { key: 'undefVal', value: undefined },
      { key: 'zebra', value: 'last' },
    ]);
  });

  it('recursively flattens nested objects with dot notation', () => {
    const result = flattenConfiguration({
      feature: {
        delete: true,
        nested: {
          depth: 2,
        },
      },
      port: 3000,
    });

    expect(result).toEqual([
      { key: 'feature.delete', value: true },
      { key: 'feature.nested.depth', value: 2 },
      { key: 'port', value: 3000 },
    ]);
  });

  it('maps empty nested objects to null values', () => {
    const result = flattenConfiguration({
      cors: {},
      tls: {},
    });

    expect(result).toEqual([
      { key: 'cors', value: null },
      { key: 'tls', value: null },
    ]);
  });

  it('preserves array values without flattening their indices', () => {
    const result = flattenConfiguration({
      tags: ['latest', 'stable'],
      emptyList: [],
    });

    expect(result).toEqual([
      { key: 'emptyList', value: [] },
      { key: 'tags', value: ['latest', 'stable'] },
    ]);
  });

  it('supports an optional key prefix', () => {
    const result = flattenConfiguration({ host: 'localhost', port: 8080 }, 'server');

    expect(result).toEqual([
      { key: 'server.host', value: 'localhost' },
      { key: 'server.port', value: 8080 },
    ]);
  });
});


describe('sortConfigurationItems', () => {
  it('sorts items by id with name fallback without mutating the input array', () => {
    const input: ConfigurationResourceItem[] = [
      { id: 'z.last', name: 'last' },
      { name: 'alpha' },
      { id: 'b.mid', name: 'mid' },
      {},
    ];
    const sorted = sortConfigurationItems(input);

    expect(sorted.map((i) => i.id || i.name || '')).toEqual([
      '',
      'alpha',
      'b.mid',
      'z.last',
    ]);
    expect(input[0].id).toBe('z.last');
  });
});

describe('loadConfigurationRoute', () => {
  it('invokes next callback and assigns loaded items on success', async () => {
    const items: ConfigurationResourceItem[] = [{ id: 'docker.local', name: 'local', type: 'docker' }];
    const loader = vi.fn().mockResolvedValue(items);
    const next = vi.fn();
    const vm: ConfigurationRouteVm & { watchers: ConfigurationResourceItem[] } = {
      watchers: [],
    };

    await loadConfigurationRoute(loader, 'watchers', next, (target, loaded) => {
      target.watchers = loaded;
    });

    expect(loader).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
    const callback = next.mock.calls[0][0];
    callback(vm);
    expect(vm.watchers).toEqual(items);
  });

  it('notifies via $eventBus when loader rejects with an Error or string', async () => {
    const emit = vi.fn();
    const next = vi.fn();

    await loadConfigurationRoute(
      vi.fn().mockRejectedValue(new Error('network down')),
      'registries',
      next,
      vi.fn(),
    );
    next.mock.calls[0][0]({ $eventBus: { emit } });
    expect(emit).toHaveBeenCalledWith(
      'notify',
      'Error when trying to load the registries (network down)',
      'error',
    );

    const next2 = vi.fn();
    await loadConfigurationRoute(
      vi.fn().mockRejectedValue('boom'),
      'triggers',
      next2,
      vi.fn(),
    );
    next2.mock.calls[0][0]({ $eventBus: { emit } });
    expect(emit).toHaveBeenCalledWith(
      'notify',
      'Error when trying to load the triggers (boom)',
      'error',
    );
  });
});
