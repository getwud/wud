import * as event from '../event';
import { Container } from '../model/container';
import * as registry from '../registry';
import * as storeContainer from '../store/container';
import Trigger from '../triggers/providers/Trigger';
import Watcher from '../watchers/Watcher';
import { resetWatchJobsForTest } from '../watchers/watchOperations';
import { mcpLocks } from './locks';
import { callTool, listToolsForContext, listToolsForMode } from './tools';
import {
    JSON_RPC_INVALID_PARAMS,
    McpAuthenticatedUser,
    McpContext,
    McpProtocolError,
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
        isSnoozed: false,
        isCoolingDown: false,
        updateKind: {
            kind: 'tag',
            localValue: '1.0.0',
            remoteValue: '1.1.0',
            semverDiff: 'minor',
        },
        image: {
            id: 'sha256:1',
            registry: { name: 'hub', url: 'https://registry-1.docker.io/v2' },
            name: 'org/app',
            tag: { value: '1.0.0', semver: true },
            digest: { watch: false, value: 'sha256:old' },
            architecture: 'amd64',
            os: 'linux',
        },
        result: {
            tag: '1.1.0',
            digest: 'sha256:new',
        },
        labels: {},
        ...overrides,
    };
}

function makeWatcher(
    type: string,
    name: string,
    overrides: Partial<Watcher> = {},
): Watcher {
    return {
        type,
        name,
        getId: () => `${type}.${name}`,
        watch: jest.fn().mockResolvedValue([]),
        getContainers: jest.fn().mockResolvedValue([]),
        watchContainer: jest.fn().mockResolvedValue({
            container: makeContainer(),
            changed: true,
        }),
        ...overrides,
    } as unknown as Watcher;
}

function makeTrigger(
    type: string,
    name: string,
    overrides: Partial<Trigger> = {},
): Trigger {
    return {
        type,
        name,
        configuration: {
            includebydefault: true,
            auto: true,
            threshold: 'all',
            rollback: false,
            rollbackwindow: 300_000,
            rollbackinterval: 10_000,
            rollbackgrace: 10_000,
        },
        getId: () => `${type}.${name}`,
        maskConfiguration: () => ({}),
        supportsBatch: () => false,
        supportsSimulation: () => false,
        isMutating: () => type === 'docker' || type === 'dockercompose',
        trigger: jest.fn().mockResolvedValue(undefined),
        triggerBatch: jest.fn().mockResolvedValue(undefined),
        ...overrides,
    } as unknown as Trigger;
}

const roUser: McpAuthenticatedUser = {
    id: 'u-ro',
    username: 'reader',
    role: 'ro',
    token: { id: 'tok-ro', scopes: ['read'] },
};

const adminReadOnlyTokenUser: McpAuthenticatedUser = {
    id: 'u-admin',
    username: 'admin',
    role: 'admin',
    token: { id: 'tok-ro2', scopes: ['read'] },
};

const rwWriteUser: McpAuthenticatedUser = {
    id: 'u-rw',
    username: 'operator',
    role: 'rw',
    token: { id: 'tok-rw', scopes: ['read', 'write'] },
};

const adminWriteUser: McpAuthenticatedUser = {
    id: 'u-admin',
    username: 'admin',
    role: 'admin',
    token: { id: 'tok-admin', scopes: ['read', 'write'] },
};

function makeContext(
    mode: McpContext['mode'],
    user: McpAuthenticatedUser = adminWriteUser,
): McpContext {
    return { mode, user, audit: {} };
}

describe('MCP tools (manage & full tiers)', () => {
    afterEach(() => {
        resetWatchJobsForTest();
        mcpLocks.clear();
        jest.restoreAllMocks();
    });

    describe('Defense-in-depth visibility & authorization', () => {
        test('listToolsForContext filters by both mode AND caller scope', () => {
            expect(
                listToolsForContext(
                    makeContext('readonly', adminWriteUser),
                ).map((t) => t.name),
            ).toHaveLength(7);

            expect(
                listToolsForContext(makeContext('manage', rwWriteUser)).map(
                    (t) => t.name,
                ),
            ).toEqual(
                expect.arrayContaining([
                    'get_update_summary',
                    'run_watch',
                    'snooze_container',
                    'unsnooze_container',
                ]),
            );
            expect(
                listToolsForContext(makeContext('manage', rwWriteUser)),
            ).toHaveLength(10);

            // RO user or read-only token never sees manage/full tools even in full mode
            expect(
                listToolsForContext(makeContext('full', roUser)),
            ).toHaveLength(7);
            expect(
                listToolsForContext(
                    makeContext('full', adminReadOnlyTokenUser),
                ),
            ).toHaveLength(7);

            // Admin with write scope in full mode sees all 12 tools
            expect(
                listToolsForContext(makeContext('full', adminWriteUser)),
            ).toHaveLength(12);
        });

        test('listToolsForMode stays backward-compatible with optional user argument', () => {
            expect(listToolsForMode('readonly')).toHaveLength(7);
            expect(listToolsForMode('manage')).toHaveLength(10);
            expect(listToolsForMode('full')).toHaveLength(12);
            expect(listToolsForMode('full', roUser)).toHaveLength(7);
        });

        test('listToolsForContext preserves exact MCP tools/list contract for all 12 tools', () => {
            const readOnlyAnnotations = {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            };

            expect(
                listToolsForContext(makeContext('full', adminWriteUser)),
            ).toEqual([
                {
                    name: 'get_update_summary',
                    description:
                        'Get an aggregated summary of monitored containers, pending updates by SemVer kind, snoozed/cooling-down counts, errors, and breakdowns by watcher and stack.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            watcher: {
                                type: 'string',
                                description: 'Optional watcher name filter.',
                            },
                            stack: {
                                type: 'string',
                                description:
                                    'Optional Compose stack name filter.',
                            },
                        },
                        additionalProperties: false,
                    },
                    annotations: readOnlyAnnotations,
                },
                {
                    name: 'list_containers',
                    description:
                        'List monitored containers with optional filtering, search, and pagination. Omits raw labels by default to keep responses compact.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            updateAvailable: {
                                type: 'boolean',
                                description:
                                    'Filter by whether an update is available.',
                            },
                            watcher: {
                                type: 'string',
                                description: 'Filter by watcher name.',
                            },
                            stack: {
                                type: 'string',
                                description: 'Filter by Compose stack name.',
                            },
                            status: {
                                type: 'string',
                                description: 'Filter by container status.',
                            },
                            semverDiff: {
                                type: 'string',
                                enum: [
                                    'major',
                                    'minor',
                                    'patch',
                                    'prerelease',
                                    'rebuild',
                                    'same',
                                    'unknown',
                                ],
                                description: 'Filter by updateKind.semverDiff.',
                            },
                            isSnoozed: {
                                type: 'boolean',
                                description: 'Filter by snoozed state.',
                            },
                            isCoolingDown: {
                                type: 'boolean',
                                description: 'Filter by cool-down state.',
                            },
                            hasError: {
                                type: 'boolean',
                                description:
                                    'Filter by whether the container has a check error.',
                            },
                            search: {
                                type: 'string',
                                description:
                                    'Case-insensitive substring match against name, displayName, image name, or stack.',
                            },
                            includeLabels: {
                                type: 'boolean',
                                default: false,
                                description:
                                    'Include raw container labels in results.',
                            },
                            limit: {
                                type: 'integer',
                                minimum: 1,
                                maximum: 500,
                                default: 100,
                                description:
                                    'Maximum number of containers to return.',
                            },
                            offset: {
                                type: 'integer',
                                minimum: 0,
                                default: 0,
                                description: 'Pagination offset.',
                            },
                        },
                        additionalProperties: false,
                    },
                    annotations: readOnlyAnnotations,
                },
                {
                    name: 'get_container',
                    description:
                        'Get detailed information for a single container by id or name (optionally scoped by watcher), including compareUrl, associated triggers, and recent check history.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            id: {
                                type: 'string',
                                description: 'Exact container ID.',
                            },
                            name: {
                                type: 'string',
                                description: 'Exact container name.',
                            },
                            watcher: {
                                type: 'string',
                                description:
                                    'Optional watcher name to disambiguate duplicate container names.',
                            },
                            historyLimit: {
                                type: 'integer',
                                minimum: 0,
                                maximum: 200,
                                default: 10,
                                description:
                                    'Number of recent history entries to include (0 to omit).',
                            },
                        },
                        additionalProperties: false,
                    },
                    annotations: readOnlyAnnotations,
                },
                {
                    name: 'get_container_history',
                    description:
                        'Get the normalized check and update history for a specific container.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            id: {
                                type: 'string',
                                description: 'Container ID.',
                            },
                            limit: {
                                type: 'integer',
                                minimum: 1,
                                maximum: 200,
                                default: 20,
                                description:
                                    'Maximum number of history entries to return.',
                            },
                        },
                        required: ['id'],
                        additionalProperties: false,
                    },
                    annotations: readOnlyAnnotations,
                },
                {
                    name: 'list_watchers',
                    description:
                        'List all configured WUD watchers with secrets masked.',
                    inputSchema: {
                        type: 'object',
                        properties: {},
                        additionalProperties: false,
                    },
                    annotations: readOnlyAnnotations,
                },
                {
                    name: 'list_triggers',
                    description:
                        'List all configured WUD triggers with secrets masked, including batch, simulation, and mutation capabilities.',
                    inputSchema: {
                        type: 'object',
                        properties: {},
                        additionalProperties: false,
                    },
                    annotations: readOnlyAnnotations,
                },
                {
                    name: 'list_registries',
                    description:
                        'List all configured WUD container registries with secrets masked.',
                    inputSchema: {
                        type: 'object',
                        properties: {},
                        additionalProperties: false,
                    },
                    annotations: readOnlyAnnotations,
                },
                {
                    name: 'run_watch',
                    description:
                        'Trigger a fresh container update check across all watchers, a specific watcher, or a single container. Supports synchronous (default) and asynchronous execution with deduplication.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            watcher: {
                                type: 'string',
                                description:
                                    'Optional watcher ID (e.g. "docker.local", "kubernetes.prod") or shorthand watcher name. Cannot be combined with containerId.',
                            },
                            containerId: {
                                type: 'string',
                                description:
                                    'Optional single container ID to check. Cannot be combined with watcher.',
                            },
                            async: {
                                type: 'boolean',
                                default: false,
                                description:
                                    'Run the watch asynchronously in the background and return immediately with a jobId.',
                            },
                        },
                        additionalProperties: false,
                    },
                    annotations: {
                        readOnlyHint: false,
                        destructiveHint: false,
                        idempotentHint: true,
                        openWorldHint: true,
                    },
                },
                {
                    name: 'snooze_container',
                    description:
                        'Snooze update notifications and triggers for a container until a future timestamp, for a relative duration, or until a newer version is released.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            id: {
                                type: 'string',
                                description: 'Container ID to snooze.',
                            },
                            duration: {
                                type: 'string',
                                description:
                                    'Optional positive duration string (e.g. "24h", "7d", "1w"). Cannot be combined with until.',
                            },
                            until: {
                                type: 'integer',
                                description:
                                    'Optional future epoch timestamp in milliseconds. Cannot be combined with duration.',
                            },
                            version: {
                                type: 'string',
                                description:
                                    'Optional candidate version/tag/digest to snooze. Defaults to the container result tag or digest.',
                            },
                        },
                        required: ['id'],
                        additionalProperties: false,
                    },
                    annotations: {
                        readOnlyHint: false,
                        destructiveHint: false,
                        idempotentHint: true,
                        openWorldHint: false,
                    },
                },
                {
                    name: 'unsnooze_container',
                    description:
                        'Clear an active snooze on a container so pending updates surface again.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            id: {
                                type: 'string',
                                description: 'Container ID to unsnooze.',
                            },
                        },
                        required: ['id'],
                        additionalProperties: false,
                    },
                    annotations: {
                        readOnlyHint: false,
                        destructiveHint: false,
                        idempotentHint: true,
                        openWorldHint: false,
                    },
                },
                {
                    name: 'run_container_trigger',
                    description:
                        'Preview (dryRun: true, default) or execute (dryRun: false) an associated trigger for a single container. Enforces trigger association, snooze, cool-down, upstream-tracking refusal, and concurrency locking.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            containerId: {
                                type: 'string',
                                description: 'Target container ID.',
                            },
                            triggerType: {
                                type: 'string',
                                description:
                                    'Trigger type (e.g. "docker", "dockercompose", "discord").',
                            },
                            triggerName: {
                                type: 'string',
                                description: 'Configured trigger name.',
                            },
                            dryRun: {
                                type: 'boolean',
                                default: true,
                                description:
                                    'When true (default), returns an execution preview with zero side effects. Set false to execute.',
                            },
                            overrideCooldown: {
                                type: 'boolean',
                                default: false,
                                description:
                                    'When true, bypasses an active update cool-down window.',
                            },
                        },
                        required: ['containerId', 'triggerType', 'triggerName'],
                        additionalProperties: false,
                    },
                    annotations: {
                        readOnlyHint: false,
                        destructiveHint: true,
                        idempotentHint: false,
                        openWorldHint: true,
                    },
                },
                {
                    name: 'run_batch_trigger',
                    description:
                        'Preview (dryRun: true, default) or execute (dryRun: false) a batch-capable trigger across multiple containers in a single atomic batch.',
                    inputSchema: {
                        type: 'object',
                        properties: {
                            containerIds: {
                                type: 'array',
                                items: { type: 'string' },
                                minItems: 1,
                                maxItems: 100,
                                description:
                                    'List of target container IDs (1-100, automatically deduplicated).',
                            },
                            triggerType: {
                                type: 'string',
                                description:
                                    'Batch-capable trigger type (e.g. "dockercompose", "discord").',
                            },
                            triggerName: {
                                type: 'string',
                                description: 'Configured trigger name.',
                            },
                            dryRun: {
                                type: 'boolean',
                                default: true,
                                description:
                                    'When true (default), previews eligible and skipped containers with zero side effects. Set false to execute.',
                            },
                            overrideCooldown: {
                                type: 'boolean',
                                default: false,
                                description:
                                    'When true, bypasses active update cool-down windows.',
                            },
                        },
                        required: [
                            'containerIds',
                            'triggerType',
                            'triggerName',
                        ],
                        additionalProperties: false,
                    },
                    annotations: {
                        readOnlyHint: false,
                        destructiveHint: true,
                        idempotentHint: false,
                        openWorldHint: true,
                    },
                },
            ]);
        });

        test('callTool enforces mode gate (-32602) before caller scope gate (isError)', async () => {
            await expect(
                callTool(
                    'run_watch',
                    {},
                    makeContext('readonly', adminWriteUser),
                ),
            ).rejects.toMatchObject({
                code: JSON_RPC_INVALID_PARAMS,
            });

            await expect(
                callTool(
                    'run_container_trigger',
                    {
                        containerId: 'c1',
                        triggerType: 'docker',
                        triggerName: 'local',
                    },
                    makeContext('manage', adminWriteUser),
                ),
            ).rejects.toBeInstanceOf(McpProtocolError);

            const forbiddenManage = await callTool(
                'run_watch',
                {},
                makeContext('manage', roUser),
            );
            expect(forbiddenManage.isError).toBe(true);
            expect(forbiddenManage.content[0].text).toContain('Forbidden');

            const forbiddenFull = await callTool(
                'run_container_trigger',
                {
                    containerId: 'c1',
                    triggerType: 'docker',
                    triggerName: 'local',
                },
                makeContext('full', adminReadOnlyTokenUser),
            );
            expect(forbiddenFull.isError).toBe(true);
            expect(forbiddenFull.content[0].text).toContain('Forbidden');
        });
    });

    describe('run_watch', () => {
        test('rejects conflicting watcher and containerId arguments', async () => {
            await expect(
                callTool(
                    'run_watch',
                    { watcher: 'local', containerId: 'local_app' },
                    makeContext('manage'),
                ),
            ).rejects.toMatchObject({ code: JSON_RPC_INVALID_PARAMS });
        });

        test('runs global sync watch and populates audit metadata', async () => {
            const w1 = makeWatcher('docker', 'local');
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: { 'docker.local': w1 },
                trigger: {},
                registry: {},
                authentication: {},
            });
            jest.spyOn(storeContainer, 'getContainers').mockReturnValue([
                makeContainer(),
            ]);

            const ctx = makeContext('manage');
            const res = await callTool('run_watch', {}, ctx);
            expect(res.isError).toBeUndefined();
            const parsed = JSON.parse(res.content[0].text);
            expect(parsed.status).toBe('completed');
            expect(parsed.scope).toBe('all');
            expect(parsed.watchersCount).toBe(1);
            expect(parsed.summary.totalContainers).toBe(1);
            expect(w1.watch).toHaveBeenCalledTimes(1);
            expect(ctx.audit).toEqual({ async: false });
        });

        test('runs global async watch with deduplication and blocks concurrent sync watch', async () => {
            let resolveWatch!: () => void;
            const watchPromise = new Promise<void>((resolve) => {
                resolveWatch = resolve;
            });
            const w1 = makeWatcher('docker', 'local', {
                watch: jest.fn().mockReturnValue(watchPromise),
            });
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: { 'docker.local': w1 },
                trigger: {},
                registry: {},
                authentication: {},
            });

            const first = await callTool(
                'run_watch',
                { async: true },
                makeContext('manage'),
            );
            const firstBody = JSON.parse(first.content[0].text);
            expect(firstBody.status).toBe('started');
            expect(firstBody.deduplicated).toBe(false);
            expect(firstBody.jobId).toBeTruthy();

            const second = await callTool(
                'run_watch',
                { async: true },
                makeContext('manage'),
            );
            const secondBody = JSON.parse(second.content[0].text);
            expect(secondBody.deduplicated).toBe(true);
            expect(secondBody.jobId).toBe(firstBody.jobId);

            const syncConflict = await callTool(
                'run_watch',
                { async: false },
                makeContext('manage'),
            );
            expect(syncConflict.isError).toBe(true);
            expect(syncConflict.content[0].text).toContain(
                'already in progress',
            );

            resolveWatch();
            await new Promise((r) => setImmediate(r));
        });

        test('runs single watcher sync & async and handles unknown/ambiguous watcher', async () => {
            const k8s = makeWatcher('kubernetes', 'prod');
            const nomad = makeWatcher('nomad', 'prod');
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {
                    'kubernetes.prod': k8s,
                    'nomad.prod': nomad,
                },
                trigger: {},
                registry: {},
                authentication: {},
            });
            jest.spyOn(storeContainer, 'getContainers').mockReturnValue([]);

            const ambiguous = await callTool(
                'run_watch',
                { watcher: 'prod' },
                makeContext('manage'),
            );
            expect(ambiguous.isError).toBe(true);
            expect(ambiguous.content[0].text).toContain('Multiple watchers');

            const notFound = await callTool(
                'run_watch',
                { watcher: 'nope' },
                makeContext('manage'),
            );
            expect(notFound.isError).toBe(true);

            const ctx = makeContext('manage');
            const ok = await callTool(
                'run_watch',
                { watcher: 'kubernetes.prod' },
                ctx,
            );
            expect(ok.isError).toBeUndefined();
            const body = JSON.parse(ok.content[0].text);
            expect(body.scope).toBe('watcher');
            expect(body.watcher).toBe('kubernetes.prod');
            expect(k8s.watch).toHaveBeenCalledTimes(1);
            expect(ctx.audit).toEqual({
                async: false,
                watcher: 'kubernetes.prod',
            });

            const asyncOk = await callTool(
                'run_watch',
                { watcher: 'kubernetes.prod', async: true },
                makeContext('manage'),
            );
            expect(asyncOk.isError).toBeUndefined();
            expect(JSON.parse(asyncOk.content[0].text).status).toBe('started');
        });

        test('runs single container watch with lock protection and handles errors', async () => {
            const container = makeContainer();
            const watcher = makeWatcher('docker', 'local', {
                getContainers: jest.fn().mockResolvedValue([container]),
                watchContainer: jest.fn().mockResolvedValue({
                    container,
                    changed: true,
                }),
            });
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: { 'docker.local': watcher },
                trigger: {},
                registry: {},
                authentication: {},
            });
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                container,
            );
            jest.spyOn(event, 'emitContainerReports').mockImplementation(
                () => undefined,
            );

            // Simulate held lock
            mcpLocks.tryAcquire(['watch:container:local_app']);
            const locked = await callTool(
                'run_watch',
                { containerId: 'local_app' },
                makeContext('manage'),
            );
            expect(locked.isError).toBe(true);
            expect(locked.content[0].text).toContain('already in progress');
            mcpLocks.clear();

            const ctx = makeContext('manage');
            const ok = await callTool(
                'run_watch',
                { containerId: 'local_app' },
                ctx,
            );
            expect(ok.isError).toBeUndefined();
            const body = JSON.parse(ok.content[0].text);
            expect(body.status).toBe('completed');
            expect(body.scope).toBe('container');
            expect(body.changed).toBe(true);
            expect(ctx.audit).toEqual({
                async: false,
                targetIds: ['local_app'],
            });

            // Missing container
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                undefined,
            );
            const missing = await callTool(
                'run_watch',
                { containerId: 'ghost' },
                makeContext('manage'),
            );
            expect(missing.isError).toBe(true);
        });
    });

    describe('snooze_container & unsnooze_container', () => {
        test('validates nand(duration, until), positive duration, and future until', async () => {
            const future = Date.now() + 60_000;
            await expect(
                callTool(
                    'snooze_container',
                    { id: 'c1', duration: '24h', until: future },
                    makeContext('manage'),
                ),
            ).rejects.toMatchObject({ code: JSON_RPC_INVALID_PARAMS });

            await expect(
                callTool(
                    'snooze_container',
                    { id: 'c1', duration: '0s' },
                    makeContext('manage'),
                ),
            ).rejects.toMatchObject({ code: JSON_RPC_INVALID_PARAMS });

            await expect(
                callTool(
                    'snooze_container',
                    { id: 'c1', duration: 'not-a-duration' },
                    makeContext('manage'),
                ),
            ).rejects.toMatchObject({ code: JSON_RPC_INVALID_PARAMS });

            await expect(
                callTool(
                    'snooze_container',
                    { id: 'c1', until: Date.now() - 1000 },
                    makeContext('manage'),
                ),
            ).rejects.toMatchObject({ code: JSON_RPC_INVALID_PARAMS });
        });

        test('snoozes container using duration, until, and default result version', async () => {
            const container = makeContainer();
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                container,
            );
            const snoozeSpy = jest
                .spyOn(storeContainer, 'snoozeContainer')
                .mockImplementation((_id, version, until) =>
                    makeContainer({
                        isSnoozed: true,
                        snoozedVersion: version,
                        snoozedUntil: until,
                    }),
                );

            const ctx = makeContext('manage');
            const res = await callTool(
                'snooze_container',
                { id: 'local_app', duration: '24h' },
                ctx,
            );
            expect(res.isError).toBeUndefined();
            expect(snoozeSpy).toHaveBeenCalledWith(
                'local_app',
                '1.1.0',
                expect.any(Number),
            );
            expect(ctx.audit).toEqual({ targetIds: ['local_app'] });

            // Explicit until + explicit version
            const future = Date.now() + 3_600_000;
            await callTool(
                'snooze_container',
                { id: 'local_app', until: future, version: '2.0.0' },
                makeContext('manage'),
            );
            expect(snoozeSpy).toHaveBeenLastCalledWith(
                'local_app',
                '2.0.0',
                future,
            );

            // No candidate version error
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                makeContainer({ result: undefined }),
            );
            const noVersion = await callTool(
                'snooze_container',
                { id: 'local_app' },
                makeContext('manage'),
            );
            expect(noVersion.isError).toBe(true);
            expect(noVersion.content[0].text).toContain('No candidate version');
        });

        test('unsnoozes container and returns error if not found', async () => {
            const container = makeContainer({ isSnoozed: true });
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                container,
            );
            const unsnoozeSpy = jest
                .spyOn(storeContainer, 'unsnoozeContainer')
                .mockReturnValue(makeContainer({ isSnoozed: false }));

            const ctx = makeContext('manage');
            const res = await callTool(
                'unsnooze_container',
                { id: 'local_app' },
                ctx,
            );
            expect(res.isError).toBeUndefined();
            expect(unsnoozeSpy).toHaveBeenCalledWith('local_app');
            expect(ctx.audit).toEqual({ targetIds: ['local_app'] });

            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                undefined,
            );
            const missing = await callTool(
                'unsnooze_container',
                { id: 'ghost' },
                makeContext('manage'),
            );
            expect(missing.isError).toBe(true);
        });
    });

    describe('run_container_trigger', () => {
        test('defaults to dryRun: true with zero side effects and includes rollback preview for docker', async () => {
            const container = makeContainer();
            const trigger = makeTrigger('docker', 'local', {
                configuration: {
                    includebydefault: true,
                    rollback: true,
                    rollbackwindow: 120_000,
                    rollbackinterval: 5_000,
                    rollbackgrace: 15_000,
                },
            });
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                container,
            );
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {},
                trigger: { 'docker.local': trigger },
                registry: {},
                authentication: {},
            });

            const ctx = makeContext('full');
            const res = await callTool(
                'run_container_trigger',
                {
                    containerId: 'local_app',
                    triggerType: 'docker',
                    triggerName: 'local',
                },
                ctx,
            );
            expect(res.isError).toBeUndefined();
            const body = JSON.parse(res.content[0].text);
            expect(body.dryRun).toBe(true);
            expect(body.executed).toBe(false);
            expect(body.canExecute).toBe(true);
            expect(body.isMutating).toBe(true);
            expect(body.preview.rollback).toEqual({
                enabled: true,
                window: 120_000,
                interval: 5_000,
                grace: 15_000,
            });
            expect(trigger.trigger).not.toHaveBeenCalled();
            expect(container.overrideCooldown).toBeUndefined();
            expect(ctx.audit).toEqual({
                dryRun: true,
                targetIds: ['local_app'],
                triggerId: 'docker.local',
                overrideCooldown: false,
            });
        });

        test('enforces strict trigger association', async () => {
            const container = makeContainer({
                triggerInclude: 'discord.alerts',
            });
            const dockerTrigger = makeTrigger('docker', 'local');
            const discordTrigger = makeTrigger('discord', 'alerts');
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                container,
            );
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {},
                trigger: {
                    'docker.local': dockerTrigger,
                    'discord.alerts': discordTrigger,
                },
                registry: {},
                authentication: {},
            });

            const res = await callTool(
                'run_container_trigger',
                {
                    containerId: 'local_app',
                    triggerType: 'docker',
                    triggerName: 'local',
                    dryRun: true,
                },
                makeContext('full'),
            );
            expect(res.isError).toBe(true);
            expect(res.content[0].text).toContain('not associated');
            expect(dockerTrigger.trigger).not.toHaveBeenCalled();
        });

        test('blocks snoozed, cooling down, no update, and upstream-tracked containers', async () => {
            const trigger = makeTrigger('docker', 'local');
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {},
                trigger: { 'docker.local': trigger },
                registry: {},
                authentication: {},
            });

            // Snoozed
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                makeContainer({ isSnoozed: true, snoozedVersion: '1.1.0' }),
            );
            const snoozedRes = await callTool(
                'run_container_trigger',
                {
                    containerId: 'local_app',
                    triggerType: 'docker',
                    triggerName: 'local',
                },
                makeContext('full'),
            );
            expect(JSON.parse(snoozedRes.content[0].text).canExecute).toBe(
                false,
            );
            expect(
                JSON.parse(snoozedRes.content[0].text).blockedReason,
            ).toContain('snoozed');

            // Cooling down (overrideCooldown: false)
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                makeContainer({
                    isCoolingDown: true,
                    coolingDownUntil: Date.now() + 60_000,
                    updateAvailable: false,
                }),
            );
            const cooldownBlocked = await callTool(
                'run_container_trigger',
                {
                    containerId: 'local_app',
                    triggerType: 'docker',
                    triggerName: 'local',
                    dryRun: false,
                },
                makeContext('full'),
            );
            expect(cooldownBlocked.isError).toBe(true);
            expect(cooldownBlocked.content[0].text).toContain('cool-down');
            expect(trigger.trigger).not.toHaveBeenCalled();

            // Cooling down with overrideCooldown: true (dryRun: true must NOT mutate container)
            const coolingContainer = makeContainer({
                isCoolingDown: true,
                coolingDownUntil: Date.now() + 60_000,
                updateAvailable: false,
            });
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                coolingContainer,
            );
            const cooldownPreview = await callTool(
                'run_container_trigger',
                {
                    containerId: 'local_app',
                    triggerType: 'docker',
                    triggerName: 'local',
                    dryRun: true,
                    overrideCooldown: true,
                },
                makeContext('full'),
            );
            expect(JSON.parse(cooldownPreview.content[0].text).canExecute).toBe(
                true,
            );
            expect(coolingContainer.overrideCooldown).toBeUndefined();

            // Upstream-tracked image refused for pull-based trigger
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                makeContainer({
                    image: {
                        id: 'sha256:1',
                        registry: {
                            name: 'hub',
                            url: 'https://registry-1.docker.io/v2',
                        },
                        name: 'local/custom',
                        tag: { value: '1.0.0', semver: true },
                        digest: { watch: false },
                        architecture: 'amd64',
                        os: 'linux',
                        upstream: {
                            source: 'label',
                            ref: 'ghcr.io/org/base:1.0.0',
                            registry: {
                                name: 'ghcr',
                                url: 'https://ghcr.io/v2',
                            },
                            name: 'org/base',
                            tag: '1.0.0',
                        },
                    },
                }),
            );
            const upstreamRefused = await callTool(
                'run_container_trigger',
                {
                    containerId: 'local_app',
                    triggerType: 'docker',
                    triggerName: 'local',
                },
                makeContext('full'),
            );
            expect(JSON.parse(upstreamRefused.content[0].text).canExecute).toBe(
                false,
            );
            expect(
                JSON.parse(upstreamRefused.content[0].text).blockedReason,
            ).toContain('upstream');
        });

        test('executes trigger on dryRun: false, sets overrideCooldown, uses lock, and releases on error', async () => {
            const container = makeContainer({
                isCoolingDown: true,
                coolingDownUntil: Date.now() + 60_000,
                updateAvailable: false,
            });
            const trigger = makeTrigger('docker', 'local');
            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                container,
            );
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {},
                trigger: { 'docker.local': trigger },
                registry: {},
                authentication: {},
            });

            // Lock conflict check
            mcpLocks.tryAcquire(['mutating:container:local_app']);
            const locked = await callTool(
                'run_container_trigger',
                {
                    containerId: 'local_app',
                    triggerType: 'docker',
                    triggerName: 'local',
                    dryRun: false,
                    overrideCooldown: true,
                },
                makeContext('full'),
            );
            expect(locked.isError).toBe(true);
            expect(locked.content[0].text).toContain('already in progress');
            mcpLocks.clear();

            // Nominal execution
            const ok = await callTool(
                'run_container_trigger',
                {
                    containerId: 'local_app',
                    triggerType: 'docker',
                    triggerName: 'local',
                    dryRun: false,
                    overrideCooldown: true,
                },
                makeContext('full'),
            );
            expect(ok.isError).toBeUndefined();
            expect(JSON.parse(ok.content[0].text).executed).toBe(true);
            expect(container.overrideCooldown).toBe(true);
            expect(trigger.trigger).toHaveBeenCalledWith(container);
            expect(mcpLocks.isLocked('mutating:container:local_app')).toBe(
                false,
            );

            // Error releases lock cleanly
            (trigger.trigger as jest.Mock).mockRejectedValueOnce(
                new Error('daemon error'),
            );
            const failed = await callTool(
                'run_container_trigger',
                {
                    containerId: 'local_app',
                    triggerType: 'docker',
                    triggerName: 'local',
                    dryRun: false,
                    overrideCooldown: true,
                },
                makeContext('full'),
            );
            expect(failed.isError).toBe(true);
            expect(failed.content[0].text).toContain('daemon error');
            expect(mcpLocks.isLocked('mutating:container:local_app')).toBe(
                false,
            );
        });
    });

    describe('run_batch_trigger', () => {
        test('rejects non-batch triggers, missing containers, and unassociated containers', async () => {
            const nonBatch = makeTrigger('docker', 'local', {
                supportsBatch: () => false,
            });
            const batchTrigger = makeTrigger('dockercompose', 'stack', {
                supportsBatch: () => true,
            });
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {},
                trigger: {
                    'docker.local': nonBatch,
                    'dockercompose.stack': batchTrigger,
                },
                registry: {},
                authentication: {},
            });

            const notBatchRes = await callTool(
                'run_batch_trigger',
                {
                    containerIds: ['c1'],
                    triggerType: 'docker',
                    triggerName: 'local',
                },
                makeContext('full'),
            );
            expect(notBatchRes.isError).toBe(true);
            expect(notBatchRes.content[0].text).toContain(
                'does not support batch',
            );

            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                undefined,
            );
            const missingRes = await callTool(
                'run_batch_trigger',
                {
                    containerIds: ['c1'],
                    triggerType: 'dockercompose',
                    triggerName: 'stack',
                },
                makeContext('full'),
            );
            expect(missingRes.isError).toBe(true);
            expect(missingRes.content[0].text).toContain('not found');

            jest.spyOn(storeContainer, 'getContainer').mockReturnValue(
                makeContainer({
                    id: 'c1',
                    triggerExclude: 'dockercompose.stack',
                }),
            );
            const unassociatedRes = await callTool(
                'run_batch_trigger',
                {
                    containerIds: ['c1'],
                    triggerType: 'dockercompose',
                    triggerName: 'stack',
                },
                makeContext('full'),
            );
            expect(unassociatedRes.isError).toBe(true);
            expect(unassociatedRes.content[0].text).toContain('not associated');
        });

        test('deduplicates IDs, partitions eligible vs skipped in dryRun, and executes atomically on dryRun: false', async () => {
            const c1 = makeContainer({ id: 'c1', name: 'web' });
            const c2 = makeContainer({
                id: 'c2',
                name: 'db',
                updateAvailable: false,
            });
            const batchTrigger = makeTrigger('dockercompose', 'stack', {
                supportsBatch: () => true,
            });
            jest.spyOn(registry, 'getState').mockReturnValue({
                watcher: {},
                trigger: { 'dockercompose.stack': batchTrigger },
                registry: {},
                authentication: {},
            });
            jest.spyOn(storeContainer, 'getContainer').mockImplementation(
                (id) => (id === 'c1' ? c1 : id === 'c2' ? c2 : undefined),
            );

            // dryRun: true (default)
            const ctx = makeContext('full');
            const previewRes = await callTool(
                'run_batch_trigger',
                {
                    containerIds: ['c1', 'c2', 'c1'],
                    triggerType: 'dockercompose',
                    triggerName: 'stack',
                },
                ctx,
            );
            expect(previewRes.isError).toBeUndefined();
            const previewBody = JSON.parse(previewRes.content[0].text);
            expect(previewBody.dryRun).toBe(true);
            expect(previewBody.executed).toBe(false);
            expect(previewBody.counts).toEqual({
                requested: 2,
                eligible: 1,
                skipped: 1,
            });
            expect(previewBody.eligible[0].containerId).toBe('c1');
            expect(previewBody.skipped[0].containerId).toBe('c2');
            expect(batchTrigger.triggerBatch).not.toHaveBeenCalled();
            expect(ctx.audit).toEqual({
                dryRun: true,
                targetIds: ['c1', 'c2'],
                triggerId: 'dockercompose.stack',
                overrideCooldown: false,
            });

            // Lock conflict prevents batch execution
            mcpLocks.tryAcquire(['mutating:container:c1']);
            const lockedRes = await callTool(
                'run_batch_trigger',
                {
                    containerIds: ['c1', 'c2'],
                    triggerType: 'dockercompose',
                    triggerName: 'stack',
                    dryRun: false,
                },
                makeContext('full'),
            );
            expect(lockedRes.isError).toBe(true);
            expect(lockedRes.content[0].text).toContain('already in progress');
            mcpLocks.clear();

            // dryRun: false executes only eligible containers
            const execRes = await callTool(
                'run_batch_trigger',
                {
                    containerIds: ['c1', 'c2'],
                    triggerType: 'dockercompose',
                    triggerName: 'stack',
                    dryRun: false,
                },
                makeContext('full'),
            );
            expect(execRes.isError).toBeUndefined();
            expect(JSON.parse(execRes.content[0].text).executed).toBe(true);
            expect(batchTrigger.triggerBatch).toHaveBeenCalledWith([c1]);
            expect(mcpLocks.isLocked('mutating:container:c1')).toBe(false);
        });
    });
});
