// @ts-nocheck
import * as configuration from './index';
import fs from 'fs';
import os from 'os';
import path from 'path';

test('getVersion should return wud version', async () => {
    configuration.wudEnvVars.WUD_VERSION = 'x.y.z';
    expect(configuration.getVersion()).toStrictEqual('x.y.z');
});

test('getVersion should fallback to package.json version when WUD_VERSION is not defined', async () => {
    delete configuration.wudEnvVars.WUD_VERSION;

    const pkg = require('../package.json');
    expect(configuration.getVersion()).toStrictEqual(pkg.version);
});

test('getLogLevel should return info by default', async () => {
    delete configuration.wudEnvVars.WUD_LOG_LEVEL;
    expect(configuration.getLogLevel()).toStrictEqual('info');
});

test('getLogLevel should return debug when overridden', async () => {
    configuration.wudEnvVars.WUD_LOG_LEVEL = 'debug';
    expect(configuration.getLogLevel()).toStrictEqual('debug');
});

test('getWatcherConfiguration should return empty object by default', async () => {
    delete configuration.wudEnvVars.WUD_WATCHER_WATCHER1_X;
    delete configuration.wudEnvVars.WUD_WATCHER_WATCHER1_Y;
    delete configuration.wudEnvVars.WUD_WATCHER_WATCHER2_X;
    delete configuration.wudEnvVars.WUD_WATCHER_WATCHER2_Y;
    expect(configuration.getWatcherConfigurations()).toStrictEqual({});
});

test('getWatcherConfiguration should return configured watchers when overridden', async () => {
    configuration.wudEnvVars.WUD_WATCHER_WATCHER1_X = 'x';
    configuration.wudEnvVars.WUD_WATCHER_WATCHER1_Y = 'y';
    configuration.wudEnvVars.WUD_WATCHER_WATCHER2_X = 'x';
    configuration.wudEnvVars.WUD_WATCHER_WATCHER2_Y = 'y';
    expect(configuration.getWatcherConfigurations()).toStrictEqual({
        watcher1: { x: 'x', y: 'y' },
        watcher2: { x: 'x', y: 'y' },
    });
});

test('getTriggerConfigurations should return empty object by default', async () => {
    delete configuration.wudEnvVars.WUD_TRIGGER_TRIGGER1_X;
    delete configuration.wudEnvVars.WUD_TRIGGER_TRIGGER1_Y;
    delete configuration.wudEnvVars.WUD_TRIGGER_TRIGGER2_X;
    delete configuration.wudEnvVars.WUD_TRIGGER_TRIGGER2_Y;
    expect(configuration.getTriggerConfigurations()).toStrictEqual({});
});

test('getTriggerConfigurations should return configured triggers when overridden', async () => {
    configuration.wudEnvVars.WUD_TRIGGER_TRIGGER1_X = 'x';
    configuration.wudEnvVars.WUD_TRIGGER_TRIGGER1_Y = 'y';
    configuration.wudEnvVars.WUD_TRIGGER_TRIGGER2_X = 'x';
    configuration.wudEnvVars.WUD_TRIGGER_TRIGGER2_Y = 'y';
    expect(configuration.getTriggerConfigurations()).toStrictEqual({
        trigger1: { x: 'x', y: 'y' },
        trigger2: { x: 'x', y: 'y' },
    });
});

test('getRegistryConfigurations should return empty object by default', async () => {
    delete configuration.wudEnvVars.WUD_REGISTRY_REGISTRY1_X;
    delete configuration.wudEnvVars.WUD_REGISTRY_REGISTRY1_Y;
    delete configuration.wudEnvVars.WUD_REGISTRY_REGISTRY1_X;
    delete configuration.wudEnvVars.WUD_REGISTRY_REGISTRY1_Y;
    expect(configuration.getRegistryConfigurations()).toStrictEqual({});
});

test('getRegistryConfigurations should return configured registries when overridden', async () => {
    configuration.wudEnvVars.WUD_REGISTRY_REGISTRY1_X = 'x';
    configuration.wudEnvVars.WUD_REGISTRY_REGISTRY1_Y = 'y';
    configuration.wudEnvVars.WUD_REGISTRY_REGISTRY2_X = 'x';
    configuration.wudEnvVars.WUD_REGISTRY_REGISTRY2_Y = 'y';
    expect(configuration.getRegistryConfigurations()).toStrictEqual({
        registry1: { x: 'x', y: 'y' },
        registry2: { x: 'x', y: 'y' },
    });
    delete configuration.wudEnvVars.WUD_REGISTRY_REGISTRY1_X;
    delete configuration.wudEnvVars.WUD_REGISTRY_REGISTRY1_Y;
    delete configuration.wudEnvVars.WUD_REGISTRY_REGISTRY2_X;
    delete configuration.wudEnvVars.WUD_REGISTRY_REGISTRY2_Y;
});

test('getRegistryConfigurations should exclude reserved defaults key while keeping explicit registry instances', () => {
    configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS = 'false';
    configuration.wudEnvVars.WUD_REGISTRY_HUB_PUBLIC_LOGIN = 'myuser';
    configuration.wudEnvVars.WUD_REGISTRY_HUB_PUBLIC_TOKEN = 'mytoken';
    try {
        const registryConfigs = configuration.getRegistryConfigurations();
        expect(registryConfigs).not.toHaveProperty('defaults');
        expect(registryConfigs).toStrictEqual({
            hub: {
                public: {
                    login: 'myuser',
                    token: 'mytoken',
                },
            },
        });
    } finally {
        delete configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS;
        delete configuration.wudEnvVars.WUD_REGISTRY_HUB_PUBLIC_LOGIN;
        delete configuration.wudEnvVars.WUD_REGISTRY_HUB_PUBLIC_TOKEN;
    }
});

test('getRegistryDefaults should return true when WUD_REGISTRY_DEFAULTS is unset', () => {
    delete configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS;
    expect(configuration.getRegistryDefaults()).toBe(true);
});

test.each([
    [true, true],
    ['true', true],
    ['TRUE', true],
    [' true ', true],
    [false, false],
    ['false', false],
    ['FALSE', false],
    [' false ', false],
])(
    'getRegistryDefaults should accept boolean-like WUD_REGISTRY_DEFAULTS=%p and return %p',
    (envValue, expected) => {
        configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS = envValue;
        try {
            expect(configuration.getRegistryDefaults()).toBe(expected);
        } finally {
            delete configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS;
        }
    },
);

test('getRegistryDefaults should parse comma-separated provider allow-list with trimming, case-insensitivity, and deduplication', () => {
    configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS =
        ' Hub , GHCR , lscr , hub ';
    try {
        expect(configuration.getRegistryDefaults()).toStrictEqual([
            'hub',
            'ghcr',
            'lscr',
        ]);
    } finally {
        delete configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS;
    }
});

test('getRegistryDefaults should accept all built-in default registry providers', () => {
    configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS =
        configuration.DEFAULT_REGISTRY_PROVIDERS.join(',');
    try {
        expect(configuration.getRegistryDefaults()).toStrictEqual([
            ...configuration.DEFAULT_REGISTRY_PROVIDERS,
        ]);
    } finally {
        delete configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS;
    }
});

test.each([
    ['unknown', /Unknown default registry provider\(s\).*unknown/],
    ['hub,typo,quay', /Unknown default registry provider\(s\).*typo/],
    ['acr', /Unknown default registry provider\(s\).*acr/],
    ['custom', /Unknown default registry provider\(s\).*custom/],
    ['dhi', /Unknown default registry provider\(s\).*dhi/],
    ['gitea', /Unknown default registry provider\(s\).*gitea/],
    ['true,hub', /Unknown default registry provider\(s\).*true/],
    ['', /not allowed to be empty/],
    ['   ', /not allowed to be empty/],
    ['hub,', /empty provider entry/],
    [',hub', /empty provider entry/],
    ['hub,,ghcr', /empty provider entry/],
    [123, /must be one of \[boolean, string\]/],
    [null, /must be one of \[boolean, string\]/],
])(
    'getRegistryDefaults should fail fast on invalid WUD_REGISTRY_DEFAULTS=%p',
    (envValue, expectedError) => {
        configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS = envValue;
        try {
            expect(() => configuration.getRegistryDefaults()).toThrow(
                expectedError,
            );
        } finally {
            delete configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS;
        }
    },
);

test('getRegistryDefaults should fail fast when nested WUD_REGISTRY_DEFAULTS_* subkeys are provided', () => {
    configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS_EXTRA = 'foo';
    try {
        expect(configuration.getRegistryConfigurations()).not.toHaveProperty(
            'defaults',
        );
        expect(() => configuration.getRegistryDefaults()).toThrow(
            /must be one of \[boolean, string\]/,
        );
    } finally {
        delete configuration.wudEnvVars.WUD_REGISTRY_DEFAULTS_EXTRA;
    }
});

test('getStoreConfiguration should return configured store', async () => {
    configuration.wudEnvVars.WUD_STORE_X = 'x';
    configuration.wudEnvVars.WUD_STORE_Y = 'y';
    expect(configuration.getStoreConfiguration()).toStrictEqual({
        x: 'x',
        y: 'y',
    });
});

test('getServerConfiguration should return configured api (new vars)', async () => {
    configuration.wudEnvVars.WUD_SERVER_PORT = '4000';
    expect(configuration.getServerConfiguration()).toStrictEqual({
        basepath: '/',
        cors: {},
        enabled: true,
        feature: {
            delete: true,
        },
        port: 4000,
        tls: {},
        ui: {
            itemsperpage: 10,
        },
    });
});

test.each([
    ['10', 10],
    ['25', 25],
    ['50', 50],
    ['100', 100],
    ['-1', -1],
    ['all', -1],
    ['ALL', -1],
    [' All ', -1],
])(
    'getServerConfiguration should accept WUD_SERVER_UI_ITEMSPERPAGE=%s and resolve to %s',
    async (envValue, expected) => {
        configuration.wudEnvVars.WUD_SERVER_UI_ITEMSPERPAGE = envValue;
        try {
            expect(configuration.getServerConfiguration().ui).toStrictEqual({
                itemsperpage: expected,
            });
        } finally {
            delete configuration.wudEnvVars.WUD_SERVER_UI_ITEMSPERPAGE;
        }
    },
);

test.each(['15', '0', '-2', 'invalid'])(
    'getServerConfiguration should reject invalid WUD_SERVER_UI_ITEMSPERPAGE=%s',
    async (envValue) => {
        configuration.wudEnvVars.WUD_SERVER_UI_ITEMSPERPAGE = envValue;
        try {
            expect(() => configuration.getServerConfiguration()).toThrow();
        } finally {
            delete configuration.wudEnvVars.WUD_SERVER_UI_ITEMSPERPAGE;
        }
    },
);

test('getPublicUrl should return request origin when no basepath is configured', async () => {
    delete configuration.wudEnvVars.WUD_PUBLIC_URL;
    delete configuration.wudEnvVars.WUD_SERVER_BASEPATH;
    const req = {
        protocol: 'https',
        headers: { host: 'wud.example.com' },
    };
    expect(configuration.getPublicUrl(req)).toStrictEqual(
        'https://wud.example.com',
    );
});

test('getPublicUrl should append basepath when configured', async () => {
    delete configuration.wudEnvVars.WUD_PUBLIC_URL;
    configuration.wudEnvVars.WUD_SERVER_BASEPATH = '/wud';
    const req = {
        protocol: 'https',
        headers: { host: 'wud.example.com' },
    };
    expect(configuration.getPublicUrl(req)).toStrictEqual(
        'https://wud.example.com/wud',
    );
});

test('getPublicUrl should append basepath to WUD_PUBLIC_URL when both are configured', async () => {
    configuration.wudEnvVars.WUD_PUBLIC_URL = 'https://wud.example.com/';
    configuration.wudEnvVars.WUD_SERVER_BASEPATH = '/wud';
    const req = {
        protocol: 'https',
        headers: { host: 'wud.example.com' },
    };
    expect(configuration.getPublicUrl(req)).toStrictEqual(
        'https://wud.example.com/wud',
    );
    delete configuration.wudEnvVars.WUD_PUBLIC_URL;
    delete configuration.wudEnvVars.WUD_SERVER_BASEPATH;
});

test('replaceSecrets must read secret in file', async () => {
    const vars = {
        WUD_SERVER_X__FILE: `${__dirname}/secret.txt`,
    };
    configuration.replaceSecrets(vars);
    expect(vars).toStrictEqual({
        WUD_SERVER_X: 'super_secret',
    });
});

test('replaceSecrets must strip trailing newline from secret file', async () => {
    const vars = {
        WUD_SERVER_X__FILE: `${__dirname}/secret_with_newline.txt`,
    };
    configuration.replaceSecrets(vars);
    expect(vars).toStrictEqual({
        WUD_SERVER_X: 'super_secret',
    });
});

test('getPrometheusConfiguration should result in enabled by default', () => {
    delete configuration.wudEnvVars.WUD_PROMETHEUS_ENABLED;
    delete configuration.wudEnvVars.WUD_PROMETHEUS_AUTH;
    expect(configuration.getPrometheusConfiguration()).toStrictEqual({
        enabled: true,
        auth: true,
    });
});

test('getPrometheusConfiguration should be disabled when overridden', () => {
    configuration.wudEnvVars.WUD_PROMETHEUS_ENABLED = 'false';
    delete configuration.wudEnvVars.WUD_PROMETHEUS_AUTH;
    expect(configuration.getPrometheusConfiguration()).toStrictEqual({
        enabled: false,
        auth: true,
    });
    delete configuration.wudEnvVars.WUD_PROMETHEUS_ENABLED;
});

test('getPrometheusConfiguration should have auth enabled by default', () => {
    delete configuration.wudEnvVars.WUD_PROMETHEUS_AUTH;
    expect(configuration.getPrometheusConfiguration().auth).toBe(true);
});

test('getPrometheusConfiguration should have auth disabled when overridden', () => {
    configuration.wudEnvVars.WUD_PROMETHEUS_AUTH = 'false';
    expect(configuration.getPrometheusConfiguration().auth).toBe(false);
    delete configuration.wudEnvVars.WUD_PROMETHEUS_AUTH;
});

test('getAuthenticationConfigurations should return auth providers and exclude reserved keys', () => {
    configuration.wudEnvVars.WUD_AUTH_ADMIN_USER = 'admin';
    configuration.wudEnvVars.WUD_AUTH_ADMIN_PASSWORD = 'password';
    configuration.wudEnvVars.WUD_AUTH_SESSION_SECRET = 'a'.repeat(32);
    configuration.wudEnvVars.WUD_AUTH_OIDC_DISCOVERY =
        'https://oidc.example.com';
    const authConfigs = configuration.getAuthenticationConfigurations();
    expect(authConfigs).toHaveProperty('oidc');
    expect(authConfigs).not.toHaveProperty('admin');
    expect(authConfigs).not.toHaveProperty('session');
    delete configuration.wudEnvVars.WUD_AUTH_ADMIN_USER;
    delete configuration.wudEnvVars.WUD_AUTH_ADMIN_PASSWORD;
    delete configuration.wudEnvVars.WUD_AUTH_SESSION_SECRET;
    delete configuration.wudEnvVars.WUD_AUTH_OIDC_DISCOVERY;
});

test('watcher digest JSON is preserved through __FILE and environment parsing', () => {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'wud-container-digests-'),
    );
    const file = path.join(directory, 'digests.json');
    const value =
        '{"Service-A":{"watchdigest":true},"db":{"watchdigest":false}}';
    try {
        fs.writeFileSync(file, `${value}\n`);
        const variables = { WUD_WATCHER_LOCAL_CONTAINERDIGESTS__FILE: file };
        configuration.replaceSecrets(variables);
        expect(configuration.get('wud.watcher', variables)).toEqual({
            local: { containerdigests: value },
        });
    } finally {
        fs.rmSync(directory, { recursive: true });
    }
});

test('watcher tag filters preserve JSON escaping through __FILE and environment parsing', () => {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'wud-container-tags-'),
    );
    const file = path.join(directory, 'tags.json');
    const value = JSON.stringify({
        immich_postgres: { taginclude: String.raw`^18-vectorchord1\.5\.0$` },
        'Service-A': { tagexclude: '-upgrade$' },
    });
    try {
        fs.writeFileSync(file, `${value}\n`);
        const variables = { WUD_WATCHER_LOCAL_CONTAINERTAGS__FILE: file };
        configuration.replaceSecrets(variables);
        expect(configuration.get('wud.watcher', variables)).toEqual({
            local: { containertags: value },
        });
    } finally {
        fs.rmSync(directory, { recursive: true });
    }
});

test('indexed environment variables are parsed as arrays', () => {
    const variables = {
        WUD_TRIGGER_DOCKERCOMPOSE_LOCAL_FILE: '/wud/docker-compose.yml',
        WUD_TRIGGER_DOCKERCOMPOSE_LOCAL_HOOKS_0_PHASE: 'pre',
        WUD_TRIGGER_DOCKERCOMPOSE_LOCAL_HOOKS_0_TYPE: 'exec',
        WUD_TRIGGER_DOCKERCOMPOSE_LOCAL_HOOKS_0_TARGET: 'helper',
        WUD_TRIGGER_DOCKERCOMPOSE_LOCAL_HOOKS_0_COMMAND: 'echo pre',
        WUD_TRIGGER_DOCKERCOMPOSE_LOCAL_HOOKS_1_PHASE: 'post',
        WUD_TRIGGER_DOCKERCOMPOSE_LOCAL_HOOKS_1_TYPE: 'exec',
        WUD_TRIGGER_DOCKERCOMPOSE_LOCAL_HOOKS_1_TARGET: 'helper',
        WUD_TRIGGER_DOCKERCOMPOSE_LOCAL_HOOKS_1_COMMAND: 'echo post',
    };
    expect(configuration.get('wud.trigger', variables)).toEqual({
        dockercompose: {
            local: {
                file: '/wud/docker-compose.yml',
                hooks: [
                    {
                        phase: 'pre',
                        type: 'exec',
                        target: 'helper',
                        command: 'echo pre',
                    },
                    {
                        phase: 'post',
                        type: 'exec',
                        target: 'helper',
                        command: 'echo post',
                    },
                ],
            },
        },
    });
});

describe('getMcpConfiguration', () => {
    const savedMcpVars: Record<string, string | undefined> = {};
    const mcpKeys = [
        'WUD_MCP_ENABLED',
        'WUD_MCP_MODE',
        'WUD_MCP_RATELIMIT',
        'WUD_MCP_ALLOWED_ORIGINS',
        'WUD_MCP_ALLOWEDORIGINS',
    ];

    beforeEach(() => {
        for (const key of mcpKeys) {
            savedMcpVars[key] = (configuration.wudEnvVars as any)[key];
            delete (configuration.wudEnvVars as any)[key];
        }
    });

    afterEach(() => {
        for (const key of mcpKeys) {
            if (savedMcpVars[key] === undefined) {
                delete (configuration.wudEnvVars as any)[key];
            } else {
                (configuration.wudEnvVars as any)[key] = savedMcpVars[key];
            }
        }
    });

    test('returns safe defaults when unset', () => {
        expect(configuration.getMcpConfiguration()).toEqual({
            enabled: false,
            mode: 'readonly',
            ratelimit: 60,
            allowedOrigins: [],
        });
    });

    test('parses WUD_MCP_ENABLED, WUD_MCP_MODE, WUD_MCP_RATELIMIT, and WUD_MCP_ALLOWED_ORIGINS', () => {
        (configuration.wudEnvVars as any).WUD_MCP_ENABLED = 'true';
        (configuration.wudEnvVars as any).WUD_MCP_MODE = 'MANAGE';
        (configuration.wudEnvVars as any).WUD_MCP_RATELIMIT = '120';
        (configuration.wudEnvVars as any).WUD_MCP_ALLOWED_ORIGINS =
            'https://a.example.com, https://b.example.com, https://a.example.com';

        expect(configuration.getMcpConfiguration()).toEqual({
            enabled: true,
            mode: 'manage',
            ratelimit: 120,
            allowedOrigins: ['https://a.example.com', 'https://b.example.com'],
        });
    });

    test('supports WUD_MCP_ALLOWEDORIGINS alias and ratelimit=0', () => {
        (configuration.wudEnvVars as any).WUD_MCP_ENABLED = 'true';
        (configuration.wudEnvVars as any).WUD_MCP_RATELIMIT = '0';
        (configuration.wudEnvVars as any).WUD_MCP_ALLOWEDORIGINS = '*';

        expect(configuration.getMcpConfiguration()).toEqual({
            enabled: true,
            mode: 'readonly',
            ratelimit: 0,
            allowedOrigins: ['*'],
        });
    });

    test('throws on invalid mode or negative ratelimit', () => {
        (configuration.wudEnvVars as any).WUD_MCP_MODE = 'invalid';
        expect(() => configuration.getMcpConfiguration()).toThrow();

        delete (configuration.wudEnvVars as any).WUD_MCP_MODE;
        (configuration.wudEnvVars as any).WUD_MCP_RATELIMIT = '-5';
        expect(() => configuration.getMcpConfiguration()).toThrow();
    });
});
