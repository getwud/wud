// @ts-nocheck
import * as configuration from '../configuration';
import Component from './Component';
import * as prometheusWatcher from '../prometheus/watcher';

jest.mock('../configuration', () => ({
    DEFAULT_REGISTRY_PROVIDERS:
        jest.requireActual('../configuration').DEFAULT_REGISTRY_PROVIDERS,
    getLogLevel: jest.fn(() => 'info'),
    getRegistryConfigurations: jest.fn(),
    getRegistryDefaults: jest.fn(),
    getTriggerConfigurations: jest.fn(),
    getWatcherConfigurations: jest.fn(),
    getAuthenticationConfigurations: jest.fn(),
}));

jest.mock('@kubernetes/client-node', () => ({
    KubeConfig: jest.fn().mockImplementation(() => ({
        loadFromCluster: jest.fn(),
        loadFromFile: jest.fn(),
        makeApiClient: jest.fn().mockReturnValue({}),
    })),
    AppsV1Api: jest.fn(),
    CoreV1Api: jest.fn(),
    BatchV1Api: jest.fn(),
}));

let registries = {};
let registryDefaults: boolean | string[] = true;
let triggers = {};
let watchers = {};
let authentications = {};

// Override the mocked functions
// We need to cast to jest.Mock or assume they are mocks because of the factory above
const mockGetRegistryConfigurations = configuration.getRegistryConfigurations;
const mockGetRegistryDefaults = configuration.getRegistryDefaults;
const mockGetTriggerConfigurations = configuration.getTriggerConfigurations;
const mockGetWatcherConfigurations = configuration.getWatcherConfigurations;
const mockGetAuthenticationConfigurations =
    configuration.getAuthenticationConfigurations;

mockGetRegistryConfigurations.mockImplementation(() => registries);
mockGetRegistryDefaults.mockImplementation(() => registryDefaults);
mockGetTriggerConfigurations.mockImplementation(() => triggers);
mockGetWatcherConfigurations.mockImplementation(() => watchers);
mockGetAuthenticationConfigurations.mockImplementation(() => authentications);

import * as registry from './index';

beforeEach(async () => {
    jest.clearAllMocks();
    prometheusWatcher.init();
    registries = {};
    registryDefaults = true;
    triggers = {};
    watchers = {};
    authentications = {};

    // Ensure default implementations return the variables
    mockGetRegistryConfigurations.mockImplementation(() => registries);
    mockGetRegistryDefaults.mockImplementation(() => registryDefaults);
    mockGetTriggerConfigurations.mockImplementation(() => triggers);
    mockGetWatcherConfigurations.mockImplementation(() => watchers);
    mockGetAuthenticationConfigurations.mockImplementation(
        () => authentications,
    );
});

afterEach(async () => {
    try {
        await registry.testable_deregisterRegistries();
        await registry.testable_deregisterTriggers();
        await registry.testable_deregisterWatchers();
        await registry.testable_deregisterAuthentications();
    } catch (e) {
        // ignore error
    }
});

test('registerComponent should warn when component does not exist', async () => {
    const registerComponent = registry.testable_registerComponent;
    expect(
        registerComponent('kind', 'provider', 'name', {}, 'path'),
    ).rejects.toThrow(/Unknown kind provider/);
});

test('registerComponents should return empty array if not components', async () => {
    const registerComponents = registry.testable_registerComponents;
    expect(registerComponents('kind', undefined, 'path')).resolves.toEqual([]);
});

test('deregisterComponent should throw when component fails to deregister', async () => {
    const deregisterComponent = registry.testable_deregisterComponent;
    const component = new Component();
    component.deregister = () => {
        throw new Error('Error x');
    };
    await expect(deregisterComponent(component)).rejects.toThrow(
        'Error when deregistering component .',
    );
});

test('registerRegistries should register all registries', async () => {
    registries = {
        hub: {
            private: {
                login: 'login',
                token: 'token',
            },
        },
        ecr: {
            private: {
                accesskeyid: 'key',
                secretaccesskey: 'secret',
                region: 'region',
            },
        },
    };
    await registry.testable_registerRegistries();
    expect(Object.keys(registry.getState().registry).sort()).toEqual([
        'alibaba.public',
        'codeberg.public',
        'docr.public',
        'ecr.private',
        'ecr.public',
        'elastic.public',
        'forgejo.public',
        'gcr.public',
        'ghcr.public',
        'gitea.public',
        'gitlab.public',
        'harbor.public',
        'hub.private',
        'hub.public',
        'icr.public',
        'jfrog.public',
        'linode.public',
        'lscr.public',
        'nexus.public',
        'ocir.public',
        'proget.public',
        'quay.public',
        'scaleway.public',
        'trueforge.public',
    ]);
});

test('registerRegistries with custom forgejo instance should keep forgejo.public intact (fixes #1316)', async () => {
    registries = {
        forgejo: {
            private: {
                url: 'http://registry.example.com',
                login: 'myuser',
                password: 'mypassword',
            },
        },
    };
    await registry.testable_registerRegistries();
    const registered = registry.getState().registry;
    expect(registered['forgejo.public']).toBeDefined();
    expect(registered['forgejo.private']).toBeDefined();
    expect(registered['forgejo.public'].configuration.url).toBe(
        'https://code.forgejo.org',
    );
    expect(registered['forgejo.private'].configuration.url).toBe(
        'http://registry.example.com',
    );
});

test('registerRegistries with custom gitea instance should keep gitea.public intact', async () => {
    registries = {
        gitea: {
            private: {
                url: 'https://gitea.example.com',
                login: 'myuser',
                password: 'mypassword',
            },
        },
    };
    await registry.testable_registerRegistries();
    const registered = registry.getState().registry;
    expect(registered['gitea.public']).toBeDefined();
    expect(registered['gitea.private']).toBeDefined();
    expect(registered['gitea.public'].configuration.url).toBe(
        'https://docker.gitea.com',
    );
    expect(registered['gitea.private'].configuration.url).toBe(
        'https://gitea.example.com',
    );
});

test('registerRegistries should allow explicitly configuring public instance', async () => {
    registries = {
        forgejo: {
            public: {
                login: 'custom-public-user',
                password: 'custom-public-password',
            },
        },
    };
    await registry.testable_registerRegistries();
    const registered = registry.getState().registry;
    expect(registered['forgejo.public']).toBeDefined();
    expect(registered['forgejo.public'].configuration.login).toBe(
        'custom-public-user',
    );
});

test('getRegistry should resolve legacy registry names like hub or ghcr to .public (fixes #1321)', async () => {
    await registry.testable_registerRegistries();
    const hubRegistry = registry.getRegistry('hub');
    expect(hubRegistry).toBeDefined();
    expect(hubRegistry.getId()).toBe('hub.public');

    const ghcrRegistry = registry.getRegistry('ghcr');
    expect(ghcrRegistry).toBeDefined();
    expect(ghcrRegistry.getId()).toBe('ghcr.public');
});

test('registerRegistries should register all anonymous registries by default', async () => {
    await registry.testable_registerRegistries();
    expect(Object.keys(registry.getState().registry).sort()).toEqual([
        'alibaba.public',
        'codeberg.public',
        'docr.public',
        'ecr.public',
        'elastic.public',
        'forgejo.public',
        'gcr.public',
        'ghcr.public',
        'gitea.public',
        'gitlab.public',
        'harbor.public',
        'hub.public',
        'icr.public',
        'jfrog.public',
        'linode.public',
        'lscr.public',
        'nexus.public',
        'ocir.public',
        'proget.public',
        'quay.public',
        'scaleway.public',
        'trueforge.public',
    ]);
});

test('registerRegistries should register no default registries when WUD_REGISTRY_DEFAULTS=false', async () => {
    registryDefaults = false;
    await registry.testable_registerRegistries();
    expect(Object.keys(registry.getState().registry)).toEqual([]);
});

test('registerRegistries should register only allowed default registries when WUD_REGISTRY_DEFAULTS is an allow-list', async () => {
    registryDefaults = ['hub', 'ghcr', 'lscr'];
    await registry.testable_registerRegistries();
    expect(Object.keys(registry.getState().registry).sort()).toEqual([
        'ghcr.public',
        'hub.public',
        'lscr.public',
    ]);
});

test('registerRegistries should still register explicitly configured registries (including *.public) when WUD_REGISTRY_DEFAULTS=false', async () => {
    registryDefaults = false;
    registries = {
        hub: {
            public: {
                login: 'myuser',
                token: 'mytoken',
            },
            private: {
                login: 'privuser',
                token: 'privtoken',
            },
        },
        custom: {
            local: {
                url: 'https://registry.example.com',
            },
        },
    };
    await registry.testable_registerRegistries();
    const registered = registry.getState().registry;
    expect(Object.keys(registered).sort()).toEqual([
        'custom.local',
        'hub.private',
        'hub.public',
    ]);
    expect(registered['hub.public'].configuration.login).toBe('myuser');
    expect(registered['hub.private'].configuration.login).toBe('privuser');
});

test('registerRegistries should merge allow-listed defaults with explicitly configured instances', async () => {
    registryDefaults = ['ghcr'];
    registries = {
        ghcr: {
            public: {
                username: 'ghuser',
                token: 'ghtoken',
            },
        },
        hub: {
            private: {
                login: 'myuser',
                token: 'mytoken',
            },
        },
    };
    await registry.testable_registerRegistries();
    const registered = registry.getState().registry;
    expect(Object.keys(registered).sort()).toEqual([
        'ghcr.public',
        'hub.private',
    ]);
    expect(registered['ghcr.public'].configuration.username).toBe('ghuser');
    expect(registered['hub.public']).toBeUndefined();
});

test('registerRegistries should propagate validation errors from getRegistryDefaults without swallowing them', async () => {
    mockGetRegistryDefaults.mockImplementation(() => {
        throw new Error('Unknown default registry provider(s): invalid');
    });
    await expect(registry.testable_registerRegistries()).rejects.toThrow(
        'Unknown default registry provider(s): invalid',
    );
});

test('registerRegistries should warn when registration errors occur', async () => {
    const spyLog = jest.spyOn(registry.testable_log, 'warn');
    registries = {
        hub: {
            private: {
                login: false,
            },
        },
    };
    await registry.testable_registerRegistries();
    expect(spyLog).toHaveBeenCalledWith(
        'Some registries failed to register (Error when registering component hub ("login" must be a string))',
    );
});

test('registerTriggers should register all triggers', async () => {
    triggers = {
        mock: {
            mock1: {},
            mock2: {},
        },
    };
    await registry.testable_registerTriggers();
    expect(Object.keys(registry.getState().trigger)).toEqual([
        'mock.mock1',
        'mock.mock2',
    ]);
});

test('registerTriggers should warn when registration errors occur', async () => {
    const spyLog = jest.spyOn(registry.testable_log, 'warn');
    triggers = {
        trigger1: {
            fail: true,
        },
    };
    await registry.testable_registerTriggers();
    expect(spyLog).toHaveBeenCalledWith(
        expect.stringContaining(
            "Some triggers failed to register (Unknown trigger provider: 'trigger1'",
        ),
    );
});

test('registerWatchers should register all watchers', async () => {
    watchers = {
        watcher1: {
            host: 'host1',
        },
        watcher2: {
            host: 'host2',
        },
    };
    await registry.testable_registerWatchers();
    expect(Object.keys(registry.getState().watcher)).toEqual([
        'docker.watcher1',
        'docker.watcher2',
    ]);
});

test('registerWatchers should register multi-provider watchers (docker, kubernetes, nomad, swarm)', async () => {
    watchers = {
        docker: {
            remote: {
                host: 'remote-host',
            },
        },
        kubernetes: {
            mycluster: {
                namespace: 'default',
            },
        },
        nomad: {
            mycluster: {
                url: 'http://nomad:4646',
            },
        },
        swarm: {
            myswarm: {
                host: 'swarm-manager',
            },
        },
    };
    await registry.testable_registerWatchers();
    expect(Object.keys(registry.getState().watcher)).toEqual([
        'docker.remote',
        'kubernetes.mycluster',
        'nomad.mycluster',
        'swarm.myswarm',
    ]);
});

test('registerWatchers should register local docker watcher by default', async () => {
    await registry.testable_registerWatchers();
    expect(Object.keys(registry.getState().watcher)).toEqual(['docker.local']);
});

test('registerWatchers should warn when registration errors occur', async () => {
    const spyLog = jest.spyOn(registry.testable_log, 'warn');
    watchers = {
        watcher1: {
            fail: true,
        },
    };
    await registry.testable_registerWatchers();
    expect(spyLog).toHaveBeenCalledWith(
        'Some watchers failed to register (Error when registering component docker ("fail" is not allowed))',
    );
});

test('registerAuthentications should register all auth strategies', async () => {
    authentications = {
        basic: {
            john: {
                user: 'john',
                hash: 'hash',
            },
            jane: {
                user: 'jane',
                hash: 'hash',
            },
        },
    };
    await registry.testable_registerAuthentications();
    expect(Object.keys(registry.getState().authentication)).toEqual([
        'basic.john',
        'basic.jane',
    ]);
});

test('registerAuthentications should warn when registration errors occur', async () => {
    const spyLog = jest.spyOn(registry.testable_log, 'warn');
    authentications = {
        basic: {
            john: {
                fail: true,
            },
        },
    };
    await registry.testable_registerAuthentications();
    expect(spyLog).toHaveBeenCalledWith(
        'Some authentications failed to register (Error when registering component basic ("fail" is not allowed))',
    );
});

test('registerAuthentications should register basic auth by default', async () => {
    await registry.testable_registerAuthentications();
    expect(Object.keys(registry.getState().authentication)).toEqual([
        'basic.basic',
    ]);
});

test('registerComponents should register components without signal handlers', async () => {
    const processSpy = jest.spyOn(process, 'on');
    registries = {
        hub: {
            private: {
                login: 'login',
                token: 'token',
            },
        },
    };
    triggers = {
        mock: {
            mock1: {},
        },
    };
    watchers = {
        watcher1: {
            host: 'host1',
        },
    };
    authentications = {
        basic: {
            john: {
                user: 'john',
                hash: 'hash',
            },
        },
    };
    await registry.registerComponents();
    expect(Object.keys(registry.getState().registry)).toContain('hub.private');
    expect(Object.keys(registry.getState().trigger)).toEqual(['mock.mock1']);
    expect(Object.keys(registry.getState().watcher)).toEqual([
        'docker.watcher1',
    ]);
    expect(Object.keys(registry.getState().authentication)).toEqual([
        'basic.john',
    ]);
    // Pure registration: no signal handlers installed
    expect(processSpy).not.toHaveBeenCalled();
    processSpy.mockRestore();
});

test('startBackground should install SIGINT and SIGTERM handlers', async () => {
    const processSpy = jest.spyOn(process, 'on');
    registry.startBackground();
    expect(processSpy).toHaveBeenCalledWith('SIGINT', expect.any(Function));
    expect(processSpy).toHaveBeenCalledWith('SIGTERM', expect.any(Function));
    processSpy.mockRestore();
});

test('init should register all components', async () => {
    registries = {
        hub: {
            private: {
                login: 'login',
                token: 'token',
            },
        },
        ecr: {
            private: {
                accesskeyid: 'key',
                secretaccesskey: 'secret',
                region: 'region',
            },
        },
    };
    triggers = {
        mock: {
            mock1: {},
            mock2: {},
        },
    };
    watchers = {
        watcher1: {
            host: 'host1',
        },
        watcher2: {
            host: 'host2',
        },
    };
    authentications = {
        basic: {
            john: {
                user: 'john',
                hash: 'hash',
            },
            jane: {
                user: 'jane',
                hash: 'hash',
            },
        },
    };
    await registry.init();
    expect(Object.keys(registry.getState().registry).sort()).toEqual([
        'alibaba.public',
        'codeberg.public',
        'docr.public',
        'ecr.private',
        'ecr.public',
        'elastic.public',
        'forgejo.public',
        'gcr.public',
        'ghcr.public',
        'gitea.public',
        'gitlab.public',
        'harbor.public',
        'hub.private',
        'hub.public',
        'icr.public',
        'jfrog.public',
        'linode.public',
        'lscr.public',
        'nexus.public',
        'ocir.public',
        'proget.public',
        'quay.public',
        'scaleway.public',
        'trueforge.public',
    ]);
    expect(Object.keys(registry.getState().trigger)).toEqual([
        'mock.mock1',
        'mock.mock2',
    ]);
    expect(Object.keys(registry.getState().watcher)).toEqual([
        'docker.watcher1',
        'docker.watcher2',
    ]);
    expect(Object.keys(registry.getState().authentication)).toEqual([
        'basic.john',
        'basic.jane',
    ]);
});

test('deregisterAll should deregister all components', async () => {
    registries = {
        hub: {
            login: 'login',
            token: 'token',
        },
        ecr: {
            accesskeyid: 'key',
            secretaccesskey: 'secret',
            region: 'region',
        },
    };
    triggers = {
        mock: {
            mock1: {},
            mock2: {},
        },
    };
    watchers = {
        watcher1: {
            host: 'host1',
        },
        watcher2: {
            host: 'host2',
        },
    };
    authentications = {
        basic: {
            john: {
                user: 'john',
                hash: 'hash',
            },
            jane: {
                user: 'jane',
                hash: 'hash',
            },
        },
    };
    await registry.init();
    await registry.testable_deregisterAll();
    expect(Object.keys(registry.getState().registry).length).toEqual(0);
    expect(Object.keys(registry.getState().trigger).length).toEqual(0);
    expect(Object.keys(registry.getState().watcher).length).toEqual(0);
    expect(Object.keys(registry.getState().authentication).length).toEqual(0);
});

test('deregisterAll should throw an error when any component fails to deregister', async () => {
    const component = new Component();
    component.deregister = () => {
        throw new Error('Fail!!!');
    };
    registry.getState().trigger = {
        trigger1: component,
    };
    await expect(registry.testable_deregisterAll()).rejects.toThrow(
        'Error when deregistering component .',
    );
});

test('deregisterRegistries should throw when errors occurred', async () => {
    const component = new Component();
    component.deregister = () => {
        throw new Error('Fail!!!');
    };
    registry.getState().registry = {
        registry1: component,
    };
    await expect(registry.testable_deregisterRegistries()).rejects.toThrow(
        'Error when deregistering component .',
    );
});

test('deregisterTriggers should throw when errors occurred', async () => {
    const component = new Component();
    component.deregister = () => {
        throw new Error('Fail!!!');
    };
    registry.getState().trigger = {
        trigger1: component,
    };
    await expect(registry.testable_deregisterTriggers()).rejects.toThrow(
        'Error when deregistering component .',
    );
});

test('deregisterWatchers should throw when errors occurred', async () => {
    const component = new Component();
    component.deregister = () => {
        throw new Error('Fail!!!');
    };
    registry.getState().watcher = {
        watcher1: component,
    };
    await expect(registry.testable_deregisterWatchers()).rejects.toThrow(
        'Error when deregistering component .',
    );
});

test('getDocumentationLink should return correct URLs for each component kind', () => {
    const getDocumentationLink = registry.testable_getDocumentationLink;
    expect(getDocumentationLink('trigger')).toBe(
        'https://getwud.app/docs/configuration/triggers',
    );
    expect(getDocumentationLink('watcher')).toBe(
        'https://getwud.app/docs/configuration/watchers',
    );
    expect(getDocumentationLink('registry')).toBe(
        'https://getwud.app/docs/configuration/registries',
    );
    expect(getDocumentationLink('authentication')).toBe(
        'https://getwud.app/docs/configuration/authentications',
    );
    expect(getDocumentationLink('unknown')).toBe(
        'https://getwud.app/docs/configuration',
    );
});

test('getHelpfulErrorMessage should include getwud.app doc link when provider not found', () => {
    const getHelpfulErrorMessage = registry.testable_getHelpfulErrorMessage;
    const message = getHelpfulErrorMessage(
        'authentication',
        'oidc_admin',
        "Cannot find module './oidc_admin'",
        ['oidc'],
    );
    expect(message).toContain(
        'For more information, visit: https://getwud.app/docs/configuration/authentications',
    );
});
