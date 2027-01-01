import { flattenConfiguration } from '@/utils/configuration';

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
