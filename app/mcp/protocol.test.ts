import * as storeContainer from '../store/container';
import * as registry from '../registry';
import { Container } from '../model/container';
import { dispatchMcpRequest } from './protocol';
import {
    DEFAULT_MCP_PROTOCOL_VERSION,
    JSON_RPC_INVALID_PARAMS,
    JSON_RPC_INVALID_REQUEST,
    JSON_RPC_METHOD_NOT_FOUND,
    MCP_RESOURCE_NOT_FOUND,
    McpContext,
} from './types';

function makeContainer(overrides: Partial<Container> = {}): Container {
    return {
        id: 'local_app',
        name: 'app',
        displayName: 'App',
        displayIcon: 'mdi:docker',
        status: 'running',
        watcher: 'local',
        stack: 'media',
        updateAvailable: true,
        updateKind: {
            kind: 'tag',
            localValue: '1.0.0',
            remoteValue: '1.1.0',
            semverDiff: 'minor',
        },
        upstreamUrl: 'https://github.com/org/app',
        changelogUrl: 'https://github.com/org/app/releases',
        image: {
            id: 'sha256:1',
            registry: { name: 'hub', url: 'https://registry-1.docker.io/v2' },
            name: 'org/app',
            tag: { value: '1.0.0', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
            revision: 'aaaaaaa',
        },
        result: {
            tag: '1.1.0',
            revision: 'bbbbbbb',
        },
        labels: { 'wud.watch': 'true' },
        ...overrides,
    };
}

const defaultContext: McpContext = {
    user: {
        id: 'u1',
        username: 'reader',
        role: 'ro',
        token: { id: 't1', scopes: ['read'] },
    },
    mode: 'readonly',
};

describe('MCP protocol dispatcher', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('JSON-RPC 2.0 validation', () => {
        test('rejects batch arrays, null, and primitives with -32600', async () => {
            for (const invalid of [[], [{}], null, 'hello', 42]) {
                const outcome = await dispatchMcpRequest(
                    invalid,
                    defaultContext,
                );
                expect(outcome.response).toEqual({
                    jsonrpc: '2.0',
                    id: null,
                    error: {
                        code: JSON_RPC_INVALID_REQUEST,
                        message: expect.stringContaining('Invalid Request'),
                    },
                });
            }
        });

        test('rejects invalid jsonrpc version, id, method, and params', async () => {
            const badVersion = await dispatchMcpRequest(
                { jsonrpc: '1.0', id: 1, method: 'ping' },
                defaultContext,
            );
            expect((badVersion.response as any).error.code).toBe(
                JSON_RPC_INVALID_REQUEST,
            );

            const badId = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: {}, method: 'ping' },
                defaultContext,
            );
            expect((badId.response as any).error.code).toBe(
                JSON_RPC_INVALID_REQUEST,
            );

            const badMethod = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 1, method: '' },
                defaultContext,
            );
            expect((badMethod.response as any).error.code).toBe(
                JSON_RPC_INVALID_REQUEST,
            );

            const badParams = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 1, method: 'ping', params: [] },
                defaultContext,
            );
            expect((badParams.response as any).error.code).toBe(
                JSON_RPC_INVALID_PARAMS,
            );
        });

        test('returns -32601 for unknown method', async () => {
            const outcome = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 9, method: 'unknown/method' },
                defaultContext,
            );
            expect(outcome.response).toEqual({
                jsonrpc: '2.0',
                id: 9,
                error: {
                    code: JSON_RPC_METHOD_NOT_FOUND,
                    message: 'Method not found: unknown/method',
                },
            });
        });
    });

    describe('lifecycle & ping', () => {
        test('initialize negotiates supported protocol versions and falls back to default', async () => {
            const older = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'initialize',
                    params: { protocolVersion: '2025-03-26' },
                },
                defaultContext,
            );
            expect(older.protocolVersion).toBe('2025-03-26');
            expect((older.response as any).result.protocolVersion).toBe(
                '2025-03-26',
            );
            expect((older.response as any).result.serverInfo.name).toBe('wud');

            const fallback = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 2,
                    method: 'initialize',
                    params: { protocolVersion: '2099-01-01' },
                },
                defaultContext,
            );
            expect(fallback.protocolVersion).toBe(DEFAULT_MCP_PROTOCOL_VERSION);
        });

        test('notifications/initialized returns null response', async () => {
            const notif = await dispatchMcpRequest(
                { jsonrpc: '2.0', method: 'notifications/initialized' },
                defaultContext,
            );
            expect(notif.response).toBeNull();

            const withId = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 1, method: 'notifications/initialized' },
                defaultContext,
            );
            expect(withId.response).toBeNull();
        });

        test('ping returns empty result object', async () => {
            const ping = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 'p1', method: 'ping' },
                defaultContext,
            );
            expect(ping.response).toEqual({
                jsonrpc: '2.0',
                id: 'p1',
                result: {},
            });
        });
    });

    describe('tools', () => {
        test('tools/list returns all 7 read-only tools with annotations', async () => {
            const outcome = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 1, method: 'tools/list' },
                defaultContext,
            );
            const tools = (outcome.response as any).result.tools;
            expect(tools.map((t: any) => t.name)).toEqual([
                'get_update_summary',
                'list_containers',
                'get_container',
                'get_container_history',
                'list_watchers',
                'list_triggers',
                'list_registries',
            ]);
            for (const tool of tools) {
                expect(tool.annotations).toEqual({
                    readOnlyHint: true,
                    destructiveHint: false,
                    idempotentHint: true,
                    openWorldHint: false,
                });
            }
        });

        test('tools/call executes get_update_summary and list_containers with filters', async () => {
            const c1 = makeContainer({
                id: 'local_app',
                name: 'app',
                watcher: 'local',
                stack: 'media',
                status: 'running',
                updateAvailable: true,
                updateKind: { kind: 'tag', semverDiff: 'minor' },
            });
            const c2 = makeContainer({
                id: 'remote_db',
                name: 'postgres',
                displayName: 'Postgres DB',
                watcher: 'remote',
                stack: 'infra',
                status: 'exited',
                updateAvailable: false,
                isSnoozed: true,
                isCoolingDown: false,
                error: { message: 'timeout' },
                updateKind: { kind: 'unknown' },
            });
            jest.spyOn(storeContainer, 'getContainers').mockImplementation(
                (query: any = {}) => {
                    return [c1, c2].filter((c) =>
                        Object.entries(query).every(
                            ([k, v]) => (c as any)[k] === v,
                        ),
                    );
                },
            );

            const summaryRes = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: {
                        name: 'get_update_summary',
                        arguments: { watcher: 'local' },
                    },
                },
                defaultContext,
            );
            const summary = JSON.parse(
                (summaryRes.response as any).result.content[0].text,
            );
            expect(summary.totalContainers).toBe(1);
            expect(summary.updatesAvailable).toBe(1);

            const listRes = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 2,
                    method: 'tools/call',
                    params: {
                        name: 'list_containers',
                        arguments: {
                            hasError: true,
                            isSnoozed: true,
                            isCoolingDown: false,
                            status: 'exited',
                            search: 'postgres',
                            includeLabels: true,
                            limit: 10,
                            offset: 0,
                        },
                    },
                },
                defaultContext,
            );
            const list = JSON.parse(
                (listRes.response as any).result.content[0].text,
            );
            expect(list.total).toBe(1);
            expect(list.containers[0].id).toBe('remote_db');
            expect(list.containers[0].labels).toBeDefined();
        });

        test('tools/call get_container supports id, name, disambiguation, associatedTriggers, and history', async () => {
            const c1 = makeContainer({ id: 'local_app', watcher: 'local' });
            const c2 = makeContainer({ id: 'remote_app', watcher: 'remote' });

            jest.spyOn(storeContainer, 'getContainer').mockImplementation(
                (id) => (id === 'local_app' ? c1 : undefined),
            );
            jest.spyOn(storeContainer, 'getContainers').mockImplementation(
                (query: any = {}) =>
                    [c1, c2].filter((c) =>
                        Object.entries(query).every(
                            ([k, v]) => (c as any)[k] === v,
                        ),
                    ),
            );
            jest.spyOn(storeContainer, 'getContainerHistory').mockReturnValue(
                [],
            );
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {},
                registry: {},
                trigger: {
                    'discord.alerts': {
                        type: 'discord',
                        name: 'alerts',
                        maskConfiguration: () => ({ url: 'https://***' }),
                        supportsBatch: () => true,
                        supportsSimulation: () => true,
                        isMutating: () => false,
                    },
                },
                authentication: {},
            } as any);

            // By ID
            const byId = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: {
                        name: 'get_container',
                        arguments: { id: 'local_app', historyLimit: 5 },
                    },
                },
                defaultContext,
            );
            const detail = JSON.parse(
                (byId.response as any).result.content[0].text,
            );
            expect(detail.id).toBe('local_app');
            expect(detail.compareUrl).toBe(
                'https://github.com/org/app/compare/aaaaaaa...bbbbbbb',
            );
            expect(detail.associatedTriggers).toHaveLength(1);

            // Ambiguous name
            const ambiguous = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 2,
                    method: 'tools/call',
                    params: {
                        name: 'get_container',
                        arguments: { name: 'app' },
                    },
                },
                defaultContext,
            );
            expect((ambiguous.response as any).result.isError).toBe(true);
            expect(
                (ambiguous.response as any).result.content[0].text,
            ).toContain('Multiple containers matched');

            // Disambiguated with watcher
            const disambiguated = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 3,
                    method: 'tools/call',
                    params: {
                        name: 'get_container',
                        arguments: { name: 'app', watcher: 'remote' },
                    },
                },
                defaultContext,
            );
            const remoteDetail = JSON.parse(
                (disambiguated.response as any).result.content[0].text,
            );
            expect(remoteDetail.id).toBe('remote_app');

            // Not found
            const missing = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 4,
                    method: 'tools/call',
                    params: {
                        name: 'get_container',
                        arguments: { id: 'does_not_exist' },
                    },
                },
                defaultContext,
            );
            expect((missing.response as any).result.isError).toBe(true);
        });

        test('tools/call get_container_history, list_watchers, list_triggers, list_registries', async () => {
            const c1 = makeContainer({ id: 'local_app' });
            jest.spyOn(storeContainer, 'getContainer').mockImplementation(
                (id) => (id === 'local_app' ? c1 : undefined),
            );
            jest.spyOn(storeContainer, 'getContainerHistory').mockReturnValue([
                {
                    id: 1,
                    containerId: 'local_app',
                    tag: '1.1.0',
                    digest: null,
                    created: null,
                    detectedAt: '2026-01-01 00:00:00',
                    version: '1.1.0',
                    revision: 'bbbbbbb',
                    link: null,
                    candidates: null,
                    preloaded: null,
                    updateAvailable: true,
                    updateKind: 'tag',
                    localValue: '1.0.0',
                    remoteValue: '1.1.0',
                    semverDiff: 'minor',
                    errorMessage: null,
                    checkedAt: '2026-01-01 00:00:00',
                },
            ]);
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {
                    'docker.local': {
                        type: 'docker',
                        name: 'local',
                        maskConfiguration: () => ({
                            socket: '/var/run/docker.sock',
                        }),
                    },
                },
                registry: {
                    'ghcr.private': {
                        type: 'ghcr',
                        name: 'private',
                        maskConfiguration: () => ({ token: 'g****z' }),
                    },
                },
                trigger: {
                    'docker.auto': {
                        type: 'docker',
                        name: 'auto',
                        maskConfiguration: () => ({ prune: true }),
                        supportsBatch: () => false,
                        supportsSimulation: () => false,
                        isMutating: () => true,
                    },
                },
                authentication: {},
            } as any);

            const histRes = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: {
                        name: 'get_container_history',
                        arguments: { id: 'local_app', limit: 10 },
                    },
                },
                defaultContext,
            );
            const hist = JSON.parse(
                (histRes.response as any).result.content[0].text,
            );
            expect(hist.count).toBe(1);
            expect(hist.history[0].revision).toBe('bbbbbbb');

            const watchersRes = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 2,
                    method: 'tools/call',
                    params: { name: 'list_watchers' },
                },
                defaultContext,
            );
            const roWatchers = JSON.parse(
                (watchersRes.response as any).result.content[0].text,
            );
            expect(roWatchers).toHaveLength(1);
            expect(roWatchers[0]).toEqual({
                id: 'docker.local',
                type: 'docker',
                name: 'local',
            });

            const triggersRes = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 3,
                    method: 'tools/call',
                    params: { name: 'list_triggers' },
                },
                defaultContext,
            );
            const triggers = JSON.parse(
                (triggersRes.response as any).result.content[0].text,
            );
            expect(triggers[0]).toEqual({
                id: 'docker.auto',
                type: 'docker',
                name: 'auto',
                supportsBatch: false,
                supportsSimulation: false,
                isMutating: true,
            });
            expect(triggers[0]).not.toHaveProperty('configuration');

            const registriesRes = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 4,
                    method: 'tools/call',
                    params: { name: 'list_registries' },
                },
                defaultContext,
            );
            const roRegistries = JSON.parse(
                (registriesRes.response as any).result.content[0].text,
            );
            expect(roRegistries[0]).toEqual({
                id: 'ghcr.private',
                type: 'ghcr',
                name: 'private',
            });
            expect(roRegistries[0]).not.toHaveProperty('configuration');

            // Admin context sees masked configurations on list tools and resources
            const adminContext: McpContext = {
                user: {
                    id: 'admin-1',
                    username: 'admin',
                    role: 'admin',
                    token: { id: 't-admin', scopes: ['read'] },
                },
                mode: 'readonly',
            };
            const adminRegistriesRes = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 5,
                    method: 'tools/call',
                    params: { name: 'list_registries' },
                },
                adminContext,
            );
            expect(
                JSON.parse(
                    (adminRegistriesRes.response as any).result.content[0].text,
                )[0].configuration.token,
            ).toBe('g****z');

            const roResourceRes = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 6,
                    method: 'resources/read',
                    params: { uri: 'wud://triggers' },
                },
                defaultContext,
            );
            const roResourceTriggers = JSON.parse(
                (roResourceRes.response as any).result.contents[0].text,
            );
            expect(roResourceTriggers[0]).not.toHaveProperty('configuration');

            const adminResourceRes = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 7,
                    method: 'resources/read',
                    params: { uri: 'wud://triggers' },
                },
                adminContext,
            );
            const adminResourceTriggers = JSON.parse(
                (adminResourceRes.response as any).result.contents[0].text,
            );
            expect(adminResourceTriggers[0].configuration).toEqual({
                prune: true,
            });
        });

        test('tools/call rejects unknown tool and invalid params with -32602', async () => {
            const unknown = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: { name: 'nope' },
                },
                defaultContext,
            );
            expect((unknown.response as any).error.code).toBe(
                JSON_RPC_INVALID_PARAMS,
            );

            const invalidArgs = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 2,
                    method: 'tools/call',
                    params: { name: 'get_container', arguments: {} },
                },
                defaultContext,
            );
            expect((invalidArgs.response as any).error.code).toBe(
                JSON_RPC_INVALID_PARAMS,
            );
        });
    });

    describe('resources', () => {
        test('lists static resources and templates and reads each URI', async () => {
            const c1 = makeContainer({ id: 'local_app' });
            jest.spyOn(storeContainer, 'getContainers').mockReturnValue([c1]);
            jest.spyOn(storeContainer, 'getContainer').mockImplementation(
                (id) => (id === 'local_app' ? c1 : undefined),
            );
            jest.spyOn(storeContainer, 'getContainerHistory').mockReturnValue(
                [],
            );
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {},
                registry: {},
                trigger: {},
                authentication: {},
            } as any);

            const listRes = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 1, method: 'resources/list' },
                defaultContext,
            );
            expect((listRes.response as any).result.resources).toHaveLength(5);

            const tplRes = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 2, method: 'resources/templates/list' },
                defaultContext,
            );
            expect(
                (tplRes.response as any).result.resourceTemplates[0]
                    .uriTemplate,
            ).toBe('wud://containers/{id}');

            for (const uri of [
                'wud://summary',
                'wud://containers',
                'wud://watchers',
                'wud://triggers',
                'wud://registries',
                'wud://containers/local_app',
            ]) {
                const readRes = await dispatchMcpRequest(
                    {
                        jsonrpc: '2.0',
                        id: 3,
                        method: 'resources/read',
                        params: { uri },
                    },
                    defaultContext,
                );
                expect((readRes.response as any).result.contents[0].uri).toBe(
                    uri,
                );
            }

            const missing = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 4,
                    method: 'resources/read',
                    params: { uri: 'wud://containers/missing' },
                },
                defaultContext,
            );
            expect((missing.response as any).error.code).toBe(
                MCP_RESOURCE_NOT_FOUND,
            );

            const unknownUri = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 5,
                    method: 'resources/read',
                    params: { uri: 'wud://unknown' },
                },
                defaultContext,
            );
            expect((unknownUri.response as any).error.code).toBe(
                MCP_RESOURCE_NOT_FOUND,
            );
        });
    });

    describe('prompts', () => {
        test('lists prompts and returns prompt messages for all 3 prompts', async () => {
            const listRes = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 1, method: 'prompts/list' },
                defaultContext,
            );
            expect(
                (listRes.response as any).result.prompts.map(
                    (p: any) => p.name,
                ),
            ).toEqual([
                'triage_updates',
                'plan_stack_update',
                'diagnose_errors',
            ]);

            const triage = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 2,
                    method: 'prompts/get',
                    params: {
                        name: 'triage_updates',
                        arguments: { watcher: 'local' },
                    },
                },
                defaultContext,
            );
            expect(
                (triage.response as any).result.messages[0].content.text,
            ).toContain('local');

            const plan = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 3,
                    method: 'prompts/get',
                    params: {
                        name: 'plan_stack_update',
                        arguments: { stack: 'media' },
                    },
                },
                defaultContext,
            );
            expect(
                (plan.response as any).result.messages[0].content.text,
            ).toContain('media');

            const planMissingStack = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 4,
                    method: 'prompts/get',
                    params: { name: 'plan_stack_update' },
                },
                defaultContext,
            );
            expect((planMissingStack.response as any).error.code).toBe(
                JSON_RPC_INVALID_PARAMS,
            );

            const diagnose = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 5,
                    method: 'prompts/get',
                    params: { name: 'diagnose_errors' },
                },
                defaultContext,
            );
            expect(
                (diagnose.response as any).result.messages[0].content.text,
            ).toContain('hasError');

            const unknownPrompt = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 6,
                    method: 'prompts/get',
                    params: { name: 'unknown_prompt' },
                },
                defaultContext,
            );
            expect((unknownPrompt.response as any).error.code).toBe(
                JSON_RPC_INVALID_PARAMS,
            );
        });
    });

    describe('Tiered instructions, visibility & audit propagation', () => {
        const writeUser = {
            id: 'u-admin',
            username: 'admin',
            role: 'admin' as const,
            token: {
                id: 't-admin',
                scopes: ['read' as const, 'write' as const],
            },
        };

        test('tailors initialize instructions based on effective capabilities', async () => {
            const roFull = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 1, method: 'initialize' },
                { ...defaultContext, mode: 'full' },
            );
            const roInstructions = (roFull.response as any).result
                .instructions as string;
            expect(roInstructions).not.toContain('run_watch');
            expect(roInstructions).not.toContain('dryRun');

            const manageWrite = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 2, method: 'initialize' },
                { user: writeUser, mode: 'manage' },
            );
            const manageInstructions = (manageWrite.response as any).result
                .instructions as string;
            expect(manageInstructions).toContain('run_watch');
            expect(manageInstructions).not.toContain('dryRun');

            const fullWrite = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 3, method: 'initialize' },
                { user: writeUser, mode: 'full' },
            );
            const fullInstructions = (fullWrite.response as any).result
                .instructions as string;
            expect(fullInstructions).toContain('run_watch');
            expect(fullInstructions).toContain('dryRun: true');
        });

        test('tools/list hides write tools from read-only callers even in full mode', async () => {
            const roList = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 1, method: 'tools/list' },
                { ...defaultContext, mode: 'full' },
            );
            expect((roList.response as any).result.tools).toHaveLength(7);

            const writeList = await dispatchMcpRequest(
                { jsonrpc: '2.0', id: 2, method: 'tools/list' },
                { user: writeUser, mode: 'full' },
            );
            expect((writeList.response as any).result.tools).toHaveLength(12);
        });

        test('exposes audit metadata on DispatchOutcome for write tool calls', async () => {
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                makeContainer(),
            );
            jest.spyOn(storeContainer, 'unsnoozeContainer').mockReturnValue(
                makeContainer({ isSnoozed: false }),
            );

            const outcome = await dispatchMcpRequest(
                {
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: {
                        name: 'unsnooze_container',
                        arguments: { id: 'local_app' },
                    },
                },
                { user: writeUser, mode: 'manage', audit: {} },
            );

            expect(outcome.isError).toBe(false);
            expect(outcome.audit).toEqual({ targetIds: ['local_app'] });
        });
    });
});
