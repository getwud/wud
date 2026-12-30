import Dockerode from 'dockerode';
import Docker from './Docker';
import {
    buildDependentContainer,
    extractContainerNetworkTarget,
    findNetworkModeDependents,
    isTransientContainerName,
    matchesContainerReference,
    planNetworkDependencyWaves,
    resolveUpdatedNetworkMode,
} from './networkCascade';
import { Container } from '../../../model/container';
import { Docker as DockerWatcher } from '../../../watchers/providers/docker/Docker';
import * as storeContainer from '../../../store/container';
import * as event from '../../../event';
import { HookManager } from '../../hooks/HookManager';
import log from '../../../log';

jest.mock('../../../registry', () => ({
    getState: () => ({
        registry: {
            hub: {
                getAuthPull: async () => undefined,
                getImageFullName: (_img: unknown, tag: string) => tag,
            },
        },
        watcher: {},
    }),
}));

const PROVIDER_OLD_ID =
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PROVIDER_NEW_ID =
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SIDECAR_OLD_ID =
    'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
const SIDECAR_NEW_ID =
    'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd';
const CHAIN_OLD_ID =
    'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const CHAIN_NEW_ID =
    'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';
const SIBLING_OLD_ID =
    '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef';
const SIBLING_NEW_ID =
    'fedcba0987654321fedcba0987654321fedcba0987654321fedcba0987654321';

function makeContainerInfo(
    id: string,
    name: string,
    networkMode: string,
    state = 'running',
): Dockerode.ContainerInfo {
    return {
        Id: id,
        Names: [`/${name}`],
        Image: `${name}:latest`,
        ImageID: `sha256:${id.slice(0, 12)}`,
        Command: '',
        Created: 0,
        Ports: [],
        Labels: {},
        State: state,
        Status: state === 'running' ? 'Up 1 hour' : 'Exited (0)',
        HostConfig: { NetworkMode: networkMode },
        NetworkSettings: { Networks: {} },
        Mounts: [],
    };
}

function makeWudContainer(
    id: string,
    name: string,
    overrides: Partial<Container> = {},
): Container {
    return {
        id,
        name,
        watcher: 'local',
        includeTags: undefined,
        excludeTags: undefined,
        transformTags: undefined,
        linkTemplate: undefined,
        displayName: name,
        displayIcon: undefined,
        status: 'running',
        updateAvailable: true,
        labels: {},
        image: {
            id: `sha256:${id.slice(0, 12)}`,
            registry: { name: 'hub', url: 'https://registry-1.docker.io/v2' },
            name: `org/${name}`,
            tag: { value: '1.0.0', semver: true },
            digest: { watch: false, repo: undefined },
            architecture: 'amd64',
            os: 'linux',
        },
        result: { tag: '1.1.0' },
        updateKind: {
            kind: 'tag',
            localValue: '1.0.0',
            remoteValue: '1.1.0',
            semverDiff: 'minor',
        },
        ...overrides,
    } as unknown as Container;
}

afterEach(() => {
    jest.restoreAllMocks();
});

describe('networkCascade pure helpers', () => {
    test('extractContainerNetworkTarget parses container:<ref> and ignores other modes', () => {
        expect(
            extractContainerNetworkTarget(`container:${PROVIDER_OLD_ID}`),
        ).toBe(PROVIDER_OLD_ID);
        expect(extractContainerNetworkTarget('container:vpn')).toBe('vpn');
        expect(extractContainerNetworkTarget('CONTAINER:my-vpn')).toBe(
            'my-vpn',
        );
        expect(extractContainerNetworkTarget('bridge')).toBeUndefined();
        expect(extractContainerNetworkTarget('host')).toBeUndefined();
        expect(extractContainerNetworkTarget('none')).toBeUndefined();
        expect(extractContainerNetworkTarget('service:vpn')).toBeUndefined();
        expect(extractContainerNetworkTarget('container:')).toBeUndefined();
        expect(extractContainerNetworkTarget(undefined)).toBeUndefined();
    });

    test('matchesContainerReference matches full ID, >=12-char short ID, and name, guarding empty strings', () => {
        expect(
            matchesContainerReference(PROVIDER_OLD_ID, PROVIDER_OLD_ID, 'vpn'),
        ).toBe(true);
        expect(
            matchesContainerReference(
                PROVIDER_OLD_ID.slice(0, 12),
                PROVIDER_OLD_ID,
                'vpn',
            ),
        ).toBe(true);
        expect(matchesContainerReference('vpn', PROVIDER_OLD_ID, 'vpn')).toBe(
            true,
        );
        expect(matchesContainerReference('/vpn', PROVIDER_OLD_ID, 'vpn')).toBe(
            true,
        );
        expect(
            matchesContainerReference(
                PROVIDER_OLD_ID.slice(0, 6),
                PROVIDER_OLD_ID,
                'vpn',
            ),
        ).toBe(false);
        expect(
            matchesContainerReference('other-vpn', PROVIDER_OLD_ID, 'vpn'),
        ).toBe(false);
        expect(matchesContainerReference('/', PROVIDER_OLD_ID, '')).toBe(false);
        expect(matchesContainerReference('', '', '')).toBe(false);
    });

    test('resolveUpdatedNetworkMode preserves name references and rewrites ID references', () => {
        expect(
            resolveUpdatedNetworkMode(
                'container:vpn',
                PROVIDER_OLD_ID,
                'vpn',
                PROVIDER_NEW_ID,
            ),
        ).toBe('container:vpn');
        expect(
            resolveUpdatedNetworkMode(
                'container:/vpn',
                PROVIDER_OLD_ID,
                'vpn',
                PROVIDER_NEW_ID,
            ),
        ).toBe('container:vpn');
        expect(
            resolveUpdatedNetworkMode(
                `container:${PROVIDER_OLD_ID}`,
                PROVIDER_OLD_ID,
                'vpn',
                PROVIDER_NEW_ID,
            ),
        ).toBe(`container:${PROVIDER_NEW_ID}`);
        expect(
            resolveUpdatedNetworkMode(
                `container:${PROVIDER_OLD_ID.slice(0, 12)}`,
                PROVIDER_OLD_ID,
                'vpn',
                PROVIDER_NEW_ID,
            ),
        ).toBe(`container:${PROVIDER_NEW_ID}`);
    });

    test('findNetworkModeDependents excludes rollback archives, recreate temp containers, and self-update helper', () => {
        expect(isTransientContainerName('/sidecar-wud-old-1700000000')).toBe(
            true,
        );
        expect(
            isTransientContainerName('/wud-wud-self-update-1700000000'),
        ).toBe(true);
        expect(isTransientContainerName('/a1b2c3d4e5f6_sidecar')).toBe(true);
        expect(isTransientContainerName('/wud-self-update')).toBe(true);
        expect(isTransientContainerName('/sidecar')).toBe(false);

        const listed = [
            makeContainerInfo(PROVIDER_OLD_ID, 'vpn', 'bridge'),
            makeContainerInfo(
                SIDECAR_OLD_ID,
                'sidecar',
                `container:${PROVIDER_OLD_ID}`,
            ),
            makeContainerInfo(CHAIN_OLD_ID, 'dns', 'container:vpn'),
            makeContainerInfo(
                '1111111111111111111111111111111111111111111111111111111111111111',
                'sidecar-wud-old-1700000000',
                `container:${PROVIDER_OLD_ID}`,
                'exited',
            ),
            makeContainerInfo(
                '5555555555555555555555555555555555555555555555555555555555555555',
                'wud-wud-self-update-1700000000',
                `container:${PROVIDER_OLD_ID}`,
                'exited',
            ),
            makeContainerInfo(
                '2222222222222222222222222222222222222222222222222222222222222222',
                'a1b2c3d4e5f6_sidecar',
                `container:${PROVIDER_OLD_ID}`,
                'exited',
            ),
            makeContainerInfo(
                '3333333333333333333333333333333333333333333333333333333333333333',
                'wud-self-update',
                `container:${PROVIDER_OLD_ID}`,
                'exited',
            ),
            makeContainerInfo(
                '4444444444444444444444444444444444444444444444444444444444444444',
                'unrelated',
                'bridge',
            ),
        ];

        const all = findNetworkModeDependents(listed, PROVIDER_OLD_ID, 'vpn');
        expect(all.map((c) => c.Names[0])).toEqual(['/dns', '/sidecar']);

        const filtered = findNetworkModeDependents(
            listed,
            PROVIDER_OLD_ID,
            'vpn',
            new Set([SIDECAR_OLD_ID]),
        );
        expect(filtered.map((c) => c.Names[0])).toEqual(['/dns']);
    });

    test('buildDependentContainer prefers store entry via getContainer and falls back to synthetic container', () => {
        const storedSidecar = makeWudContainer(SIDECAR_OLD_ID, 'sidecar');
        const getContainerSpy = jest
            .spyOn(storeContainer, 'getContainer')
            .mockImplementation((id) =>
                id === SIDECAR_OLD_ID ? storedSidecar : undefined,
            );

        const hit = buildDependentContainer(
            makeContainerInfo(
                SIDECAR_OLD_ID,
                'sidecar',
                `container:${PROVIDER_OLD_ID}`,
            ),
            'local',
        );
        expect(hit).toBe(storedSidecar);

        const miss = buildDependentContainer(
            makeContainerInfo(
                CHAIN_OLD_ID,
                'unmanaged-sidecar',
                `container:${PROVIDER_OLD_ID}`,
                'exited',
            ),
            'local',
        );
        expect(miss.id).toBe(CHAIN_OLD_ID);
        expect(miss.name).toBe('unmanaged-sidecar');
        expect(miss.watcher).toBe('local');
        expect(miss.status).toBe('exited');
        expect(getContainerSpy).toHaveBeenCalledTimes(2);
    });

    test('planNetworkDependencyWaves handles direct chains, transitive unchanged intermediates, multi-watcher isolation, and cycles', () => {
        const provider = makeWudContainer(PROVIDER_OLD_ID, 'vpn');
        const sidecar = makeWudContainer(SIDECAR_OLD_ID, 'sidecar');
        const chain = makeWudContainer(CHAIN_OLD_ID, 'proxy');
        const independent = makeWudContainer(
            '5555555555555555555555555555555555555555555555555555555555555555',
            'standalone',
        );

        const listedByWatcher = new Map<string, Dockerode.ContainerInfo[]>([
            [
                'local',
                [
                    makeContainerInfo(PROVIDER_OLD_ID, 'vpn', 'bridge'),
                    makeContainerInfo(
                        SIDECAR_OLD_ID,
                        'sidecar',
                        `container:${PROVIDER_OLD_ID}`,
                    ),
                    makeContainerInfo(
                        CHAIN_OLD_ID,
                        'proxy',
                        `container:${SIDECAR_OLD_ID}`,
                    ),
                    makeContainerInfo(independent.id, 'standalone', 'bridge'),
                ],
            ],
        ]);

        // Full 3-hop chain in batch
        const plan = planNetworkDependencyWaves(
            [chain, sidecar, provider, independent],
            listedByWatcher,
        );
        expect(plan.waves.map((w) => w.map((c) => c.name))).toEqual([
            ['vpn', 'standalone'],
            ['sidecar'],
            ['proxy'],
        ]);
        expect(plan.dependentToProvider.get(SIDECAR_OLD_ID)).toBe(
            PROVIDER_OLD_ID,
        );
        expect(plan.dependentToProvider.get(CHAIN_OLD_ID)).toBe(SIDECAR_OLD_ID);

        // Transitive chain A <- B <- C when only A and C are in the batch
        const transitivePlan = planNetworkDependencyWaves(
            [chain, provider],
            listedByWatcher,
        );
        expect(transitivePlan.waves.map((w) => w.map((c) => c.name))).toEqual([
            ['vpn'],
            ['proxy'],
        ]);
        expect(transitivePlan.dependentToProvider.get(CHAIN_OLD_ID)).toBe(
            SIDECAR_OLD_ID,
        );

        // Multi-watcher isolation: same container name on watcher B does not depend on watcher A
        const remoteSidecar = makeWudContainer(SIBLING_OLD_ID, 'sidecar', {
            watcher: 'remote',
        });
        const multiWatcherListed = new Map<string, Dockerode.ContainerInfo[]>([
            ['local', [makeContainerInfo(PROVIDER_OLD_ID, 'vpn', 'bridge')]],
            [
                'remote',
                [makeContainerInfo(SIBLING_OLD_ID, 'sidecar', 'container:vpn')],
            ],
        ]);
        const multiPlan = planNetworkDependencyWaves(
            [remoteSidecar, provider],
            multiWatcherListed,
        );
        expect(multiPlan.waves).toHaveLength(1);
        expect(multiPlan.dependentToProvider.size).toBe(0);

        // Cycle safety: A -> B -> A must terminate cleanly with both included
        const cycleListed = new Map<string, Dockerode.ContainerInfo[]>([
            [
                'local',
                [
                    makeContainerInfo(
                        PROVIDER_OLD_ID,
                        'a',
                        `container:${SIDECAR_OLD_ID}`,
                    ),
                    makeContainerInfo(
                        SIDECAR_OLD_ID,
                        'b',
                        `container:${PROVIDER_OLD_ID}`,
                    ),
                ],
            ],
        ]);
        const cyclePlan = planNetworkDependencyWaves(
            [
                makeWudContainer(PROVIDER_OLD_ID, 'a'),
                makeWudContainer(SIDECAR_OLD_ID, 'b'),
            ],
            cycleListed,
        );
        expect(
            cyclePlan.waves
                .flat()
                .map((c) => c.name)
                .sort(),
        ).toEqual(['a', 'b']);
    });
});

interface MockContainerSpec {
    id: string;
    nextId: string;
    name: string;
    networkMode: string;
    running: boolean;
    autoRemove?: boolean;
    image?: string;
    imageId?: string;
    sameImageId?: boolean;
    failCreate?: boolean;
}

interface MockContainerState {
    id: string;
    name: string;
    networkMode: string;
    running: boolean;
    autoRemove: boolean;
    image: string;
    imageId: string;
    failCreate: boolean;
}

describe('Docker trigger network_mode cascade integration', () => {
    function buildDockerTrigger(configOverrides: Record<string, unknown> = {}) {
        const trigger = new Docker();
        trigger.name = 'local';
        trigger.log = log;
        trigger.configuration = {
            prune: false,
            dryrun: false,
            autoremovetimeout: 10000,
            multinetworkfallback: true,
            selfupdate: false,
            selfupdatetimeout: 120000,
            allowlabelhooks: true,
            allowcrosscontainerhooks: false,
            rollback: false,
            rollbackwindow: 300000,
            rollbackinterval: 10000,
            rollbackgrace: 10000,
            ...configOverrides,
        } as unknown as Docker['configuration'];
        return trigger;
    }

    function buildMockDockerEnv(specs: Record<string, MockContainerSpec>) {
        const stateById = new Map<string, MockContainerState>();
        const nextIdByName = new Map<string, string>();
        const sameImageByName = new Set<string>();
        const createdSpecs: Array<{
            name: string;
            spec: Dockerode.ContainerCreateOptions;
        }> = [];

        for (const s of Object.values(specs)) {
            const imgId = s.imageId || `sha256:old-${s.name}`;
            stateById.set(s.id, {
                id: s.id,
                name: s.name,
                networkMode: s.networkMode,
                running: s.running,
                autoRemove: s.autoRemove === true,
                image: s.image || `org/${s.name}:1.0.0`,
                imageId: imgId,
                failCreate: s.failCreate === true,
            });
            nextIdByName.set(s.name, s.nextId);
            if (s.sameImageId) {
                sameImageByName.add(s.name);
            }
        }

        const makeHandle = (id: string) => ({
            id,
            inspect: jest.fn(async () => {
                const entry = stateById.get(id);
                if (!entry) {
                    const err = new Error(
                        `No such container: ${id}`,
                    ) as Error & {
                        statusCode?: number;
                    };
                    err.statusCode = 404;
                    throw err;
                }
                return {
                    Id: entry.id,
                    Name: `/${entry.name}`,
                    Image: entry.imageId,
                    State: {
                        Running: entry.running,
                        Health: { Status: 'healthy' },
                    },
                    Config: {
                        Image: entry.image,
                        Hostname: entry.name,
                        ExposedPorts: { '80/tcp': {} },
                        Labels: {},
                        Env: [],
                    },
                    HostConfig: {
                        NetworkMode: entry.networkMode,
                        AutoRemove: entry.autoRemove,
                    },
                    NetworkSettings: { Networks: {} },
                };
            }),
            stop: jest.fn(async () => {
                const entry = stateById.get(id);
                if (entry) {
                    entry.running = false;
                    if (entry.autoRemove) {
                        stateById.delete(id);
                    }
                }
            }),
            rename: jest.fn(async () => undefined),
            remove: jest.fn(async () => {
                stateById.delete(id);
            }),
            wait: jest.fn(async () => undefined),
            start: jest.fn(async () => {
                const entry = stateById.get(id);
                if (entry) {
                    entry.running = true;
                }
            }),
        });

        const dockerApi = {
            listContainers: jest.fn(async () =>
                Array.from(stateById.values()).map((entry) =>
                    makeContainerInfo(
                        entry.id,
                        entry.name,
                        entry.networkMode,
                        entry.running ? 'running' : 'exited',
                    ),
                ),
            ),
            getContainer: jest.fn((idOrName: string) => {
                if (stateById.has(idOrName)) {
                    return makeHandle(idOrName);
                }
                for (const entry of stateById.values()) {
                    if (entry.name === idOrName.replace(/^\//, '')) {
                        return makeHandle(entry.id);
                    }
                }
                return makeHandle(idOrName);
            }),
            getImage: jest.fn((ref: string) => ({
                inspect: jest.fn(async () => {
                    const matchingSame = Array.from(sameImageByName).find(
                        (name) => ref.includes(name),
                    );
                    if (matchingSame) {
                        return {
                            Id: `sha256:old-${matchingSame}`,
                            Config: { Labels: {} },
                        };
                    }
                    return {
                        Id: ref.includes('1.1.0')
                            ? `sha256:new-${ref}`
                            : `sha256:old-${ref}`,
                        Config: { Labels: {} },
                    };
                }),
            })),
            pull: jest.fn(async () => ({
                on: (ev: string, cb: () => void) => {
                    if (ev === 'end') setImmediate(cb);
                },
            })),
            modem: {
                followProgress: (
                    _stream: unknown,
                    onFinished: (err: unknown) => void,
                ) => onFinished(null),
            },
            createContainer: jest.fn(
                async (spec: Dockerode.ContainerCreateOptions) => {
                    const name = spec.name || '';
                    const oldEntry = Array.from(stateById.values()).find(
                        (e) => e.name === name,
                    );
                    if (oldEntry?.failCreate) {
                        throw new Error(`create failed for ${name}`);
                    }
                    const newId = nextIdByName.get(name) || `new-${name}`;
                    createdSpecs.push({ name, spec });
                    stateById.set(newId, {
                        id: newId,
                        name,
                        networkMode: spec.HostConfig?.NetworkMode || 'bridge',
                        running: false,
                        autoRemove: spec.HostConfig?.AutoRemove === true,
                        image: spec.Image || '',
                        imageId: `sha256:new-${name}`,
                        failCreate: false,
                    });
                    return makeHandle(newId);
                },
            ),
        };

        const watcher = {
            dockerApi,
            configuration: { socket: '/var/run/docker.sock' },
            reconcileContainer: jest.fn(async () => undefined),
        } as unknown as DockerWatcher;

        return { dockerApi, watcher, stateById, createdSpecs };
    }

    test('cascades network_mode: container:<oldId> sidecar, preserves name refs, and keeps stopped dependents stopped', async () => {
        const trigger = buildDockerTrigger();
        const { watcher, createdSpecs, stateById } = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            sidecar: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'sidecar',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
            namedSidecar: {
                id: SIBLING_OLD_ID,
                nextId: SIBLING_NEW_ID,
                name: 'dns',
                networkMode: 'container:vpn',
                running: true,
            },
            chain: {
                id: CHAIN_OLD_ID,
                nextId: CHAIN_NEW_ID,
                name: 'proxy',
                networkMode: `container:${SIDECAR_OLD_ID}`,
                running: false,
            },
        });

        jest.spyOn(trigger, 'getWatcher').mockReturnValue(watcher);
        jest.spyOn(trigger, 'resolveSelfContainerId').mockResolvedValue(
            undefined,
        );
        jest.spyOn(trigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(trigger, 'getNewImageFullName').mockReturnValue(
            'org/vpn:1.1.0',
        );

        await trigger.trigger(makeWudContainer(PROVIDER_OLD_ID, 'vpn'));

        expect(createdSpecs.map((c) => c.name)).toEqual([
            'vpn',
            'dns',
            'sidecar',
            'proxy',
        ]);
        // Portable name reference preserved
        expect(createdSpecs[1].spec.HostConfig?.NetworkMode).toBe(
            'container:vpn',
        );
        // ID reference rewritten to new provider ID and Hostname/ExposedPorts stripped
        expect(createdSpecs[2].spec.HostConfig?.NetworkMode).toBe(
            `container:${PROVIDER_NEW_ID}`,
        );
        expect(createdSpecs[2].spec.Hostname).toBeUndefined();
        expect(createdSpecs[2].spec.ExposedPorts).toBeUndefined();
        // Chained sidecar rewritten to new intermediate ID and kept stopped
        expect(createdSpecs[3].spec.HostConfig?.NetworkMode).toBe(
            `container:${SIDECAR_NEW_ID}`,
        );
        expect(stateById.get(SIDECAR_NEW_ID)?.running).toBe(true);
        expect(stateById.get(CHAIN_NEW_ID)?.running).toBe(false);
    });

    test('isolates dependent failure: continues recreating remaining siblings and never emits conflicting failure events', async () => {
        const trigger = buildDockerTrigger();
        const { watcher, createdSpecs } = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            brokenSidecar: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'aaa-broken',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
                failCreate: true,
            },
            healthySidecar: {
                id: SIBLING_OLD_ID,
                nextId: SIBLING_NEW_ID,
                name: 'zzz-healthy',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
        });

        jest.spyOn(trigger, 'getWatcher').mockReturnValue(watcher);
        jest.spyOn(trigger, 'resolveSelfContainerId').mockResolvedValue(
            undefined,
        );
        jest.spyOn(trigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(trigger, 'getNewImageFullName').mockReturnValue(
            'org/vpn:1.1.0',
        );
        const successSpy = jest.spyOn(event, 'emitContainerUpdateSuccess');
        const failureSpy = jest.spyOn(event, 'emitContainerUpdateFailure');
        const postHookSpy = jest.spyOn(HookManager, 'runPostHooks');
        const failHookSpy = jest.spyOn(HookManager, 'runFailureHooks');

        await expect(
            trigger.trigger(makeWudContainer(PROVIDER_OLD_ID, 'vpn')),
        ).resolves.toBeUndefined();

        // Remaining sibling zzz-healthy was still recreated despite aaa-broken failing
        expect(createdSpecs.map((c) => c.name)).toEqual(['vpn', 'zzz-healthy']);
        expect(successSpy).toHaveBeenCalledTimes(1);
        expect(postHookSpy).toHaveBeenCalledTimes(1);
        expect(failureSpy).not.toHaveBeenCalled();
        expect(failHookSpy).not.toHaveBeenCalled();
    });

    test('disables health-gated rollback on cascaded recreateOnly dependents even when trigger rollback is enabled', async () => {
        const trigger = buildDockerTrigger({ rollback: true });
        const { watcher, createdSpecs } = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            sidecar: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'sidecar',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
        });

        jest.spyOn(trigger, 'getWatcher').mockReturnValue(watcher);
        jest.spyOn(trigger, 'resolveSelfContainerId').mockResolvedValue(
            undefined,
        );
        jest.spyOn(trigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(trigger, 'getNewImageFullName').mockReturnValue(
            'org/vpn:1.1.0',
        );
        const replaceSpy = jest.spyOn(trigger, 'replaceWithHealthGate');

        await trigger.trigger(makeWudContainer(PROVIDER_OLD_ID, 'vpn'));

        expect(createdSpecs.map((c) => c.name)).toEqual(['vpn', 'sidecar']);
        expect(replaceSpy).toHaveBeenCalledTimes(2);
        // Provider ran with gateHealth=true; cascaded sidecar ran with gateHealth=false & emitRollback=false
        expect(replaceSpy.mock.calls[0][8].gateHealth).toBe(true);
        expect(replaceSpy.mock.calls[1][8].gateHealth).toBe(false);
        expect(replaceSpy.mock.calls[1][8].emitRollback).toBe(false);
    });

    test('cascades dependents when provider uses AutoRemove: true', async () => {
        const trigger = buildDockerTrigger();
        const { watcher, createdSpecs } = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
                autoRemove: true,
            },
            sidecar: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'sidecar',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
        });

        jest.spyOn(trigger, 'getWatcher').mockReturnValue(watcher);
        jest.spyOn(trigger, 'resolveSelfContainerId').mockResolvedValue(
            undefined,
        );
        jest.spyOn(trigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(trigger, 'getNewImageFullName').mockReturnValue(
            'org/vpn:1.1.0',
        );

        await trigger.trigger(makeWudContainer(PROVIDER_OLD_ID, 'vpn'));

        expect(createdSpecs.map((c) => c.name)).toEqual(['vpn', 'sidecar']);
        expect(createdSpecs[1].spec.HostConfig?.NetworkMode).toBe(
            `container:${PROVIDER_NEW_ID}`,
        );
    });

    test('does not cascade when provider rolls back or dryrun is enabled', async () => {
        const trigger = buildDockerTrigger({ dryrun: true });
        const { watcher, createdSpecs } = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            sidecar: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'sidecar',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
        });

        jest.spyOn(trigger, 'getWatcher').mockReturnValue(watcher);
        jest.spyOn(trigger, 'resolveSelfContainerId').mockResolvedValue(
            undefined,
        );
        jest.spyOn(trigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(trigger, 'getNewImageFullName').mockReturnValue(
            'org/vpn:1.1.0',
        );

        await trigger.trigger(makeWudContainer(PROVIDER_OLD_ID, 'vpn'));
        expect(createdSpecs).toHaveLength(0);

        // Provider rollback must skip cascade
        const rbTrigger = buildDockerTrigger({ rollback: true });
        const rbEnv = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            sidecar: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'sidecar',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
        });
        jest.spyOn(rbTrigger, 'getWatcher').mockReturnValue(rbEnv.watcher);
        jest.spyOn(rbTrigger, 'resolveSelfContainerId').mockResolvedValue(
            undefined,
        );
        jest.spyOn(rbTrigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(rbTrigger, 'getNewImageFullName').mockReturnValue(
            'org/vpn:1.1.0',
        );
        jest.spyOn(rbTrigger, 'replaceWithHealthGate').mockResolvedValue({
            rolledBack: true,
            reason: 'unhealthy',
            durationMs: 100,
            status: 'succeeded',
            containerId: PROVIDER_OLD_ID,
        });

        await rbTrigger.trigger(makeWudContainer(PROVIDER_OLD_ID, 'vpn'));
        expect(rbEnv.createdSpecs).toHaveLength(0);
    });

    test('skips WUD self-dependent when selfupdate=false and defers WUD last when selfupdate=true', async () => {
        // selfupdate=false -> skipped
        const skipTrigger = buildDockerTrigger({ selfupdate: false });
        const skipEnv = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            wudSelf: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'aaa-wud',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
        });
        jest.spyOn(skipTrigger, 'getWatcher').mockReturnValue(skipEnv.watcher);
        jest.spyOn(skipTrigger, 'resolveSelfContainerId').mockResolvedValue(
            SIDECAR_OLD_ID,
        );
        jest.spyOn(skipTrigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(skipTrigger, 'getNewImageFullName').mockReturnValue(
            'org/vpn:1.1.0',
        );

        await skipTrigger.trigger(makeWudContainer(PROVIDER_OLD_ID, 'vpn'));
        expect(skipEnv.createdSpecs.map((c) => c.name)).toEqual(['vpn']);

        // selfupdate=true -> non-self sibling zzz-app runs BEFORE aaa-wud helper
        const order: string[] = [];
        const selfTrigger = buildDockerTrigger({ selfupdate: true });
        const selfEnv = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            wudSelf: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'aaa-wud',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
            sibling: {
                id: SIBLING_OLD_ID,
                nextId: SIBLING_NEW_ID,
                name: 'zzz-app',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
        });
        jest.spyOn(selfTrigger, 'getWatcher').mockReturnValue(selfEnv.watcher);
        jest.spyOn(selfTrigger, 'resolveSelfContainerId').mockResolvedValue(
            SIDECAR_OLD_ID,
        );
        jest.spyOn(selfTrigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(selfTrigger, 'getNewImageFullName').mockReturnValue(
            'org/vpn:1.1.0',
        );
        const origCreate = selfEnv.dockerApi.createContainer;
        selfEnv.dockerApi.createContainer = jest.fn(async (spec) => {
            order.push(spec.name || '');
            return origCreate(spec);
        });
        jest.spyOn(selfTrigger, 'spawnSelfUpdateHelper').mockImplementation(
            async () => {
                order.push('aaa-wud-helper');
            },
        );

        await selfTrigger.trigger(makeWudContainer(PROVIDER_OLD_ID, 'vpn'));
        expect(order).toEqual(['vpn', 'zzz-app', 'aaa-wud-helper']);
    });

    test('triggerBatch orders waves, deduplicates updates, handles transitive unchanged intermediates, and recreates same-image dependents', async () => {
        const trigger = buildDockerTrigger();
        const { watcher, createdSpecs } = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            // Unchanged intermediate NOT in batch (cascaded by vpn)
            intermediate: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'sidecar',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
            // Batch dependent whose pulled image matches current local image ID
            proxy: {
                id: CHAIN_OLD_ID,
                nextId: CHAIN_NEW_ID,
                name: 'proxy',
                networkMode: `container:${SIDECAR_OLD_ID}`,
                running: true,
                sameImageId: true,
            },
        });

        jest.spyOn(trigger, 'getWatcher').mockReturnValue(watcher);
        jest.spyOn(trigger, 'resolveSelfContainerId').mockResolvedValue(
            undefined,
        );
        jest.spyOn(trigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(trigger, 'getNewImageFullName').mockImplementation(
            (_reg, c) => `org/${c.name}:1.1.0`,
        );

        const provider = makeWudContainer(PROVIDER_OLD_ID, 'vpn');
        const proxy = makeWudContainer(CHAIN_OLD_ID, 'proxy');

        // Pass proxy BEFORE vpn to verify transitive topological wave ordering
        await trigger.triggerBatch([proxy, provider]);

        expect(createdSpecs.map((c) => c.name)).toEqual([
            'vpn',
            'sidecar',
            'proxy',
        ]);
        expect(createdSpecs[1].spec.HostConfig?.NetworkMode).toBe(
            `container:${PROVIDER_NEW_ID}`,
        );
        // Proxy was NOT stranded by same-image check and attached to cascaded sidecar's NEW ID
        expect(createdSpecs[2].spec.Image).toBe('docker.io/org/proxy:1.1.0');
        expect(createdSpecs[2].spec.HostConfig?.NetworkMode).toBe(
            `container:${SIDECAR_NEW_ID}`,
        );
    });

    test('does not cascade when invoked on a dockercompose subclass', async () => {
        const trigger = buildDockerTrigger();
        trigger.type = 'dockercompose';
        const { watcher, createdSpecs } = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            sidecar: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'sidecar',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
        });

        jest.spyOn(trigger, 'getWatcher').mockReturnValue(watcher);
        jest.spyOn(trigger, 'resolveSelfContainerId').mockResolvedValue(
            undefined,
        );
        jest.spyOn(trigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(trigger, 'getNewImageFullName').mockReturnValue(
            'org/vpn:1.1.0',
        );

        await trigger.trigger(makeWudContainer(PROVIDER_OLD_ID, 'vpn'));
        expect(createdSpecs.map((c) => c.name)).toEqual(['vpn']);
    });

    test('resolveNetworkMode without forceRecreate still skips when pulled image ID is unchanged', async () => {
        const trigger = buildDockerTrigger();
        const { watcher, createdSpecs } = buildMockDockerEnv({
            sidecar: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'sidecar',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
                sameImageId: true,
            },
        });

        jest.spyOn(trigger, 'getWatcher').mockReturnValue(watcher);
        jest.spyOn(trigger, 'resolveSelfContainerId').mockResolvedValue(
            undefined,
        );
        jest.spyOn(trigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(trigger, 'getNewImageFullName').mockReturnValue(
            'org/sidecar:1.1.0',
        );

        await trigger.performUpdate(
            makeWudContainer(SIDECAR_OLD_ID, 'sidecar'),
            {
                resolveNetworkMode: async () => `container:${PROVIDER_OLD_ID}`,
            },
        );
        expect(createdSpecs).toHaveLength(0);
    });

    test('triggerBatch defers WUD self-update into a trailing wave in multi-wave batches', async () => {
        const order: string[] = [];
        const trigger = buildDockerTrigger({ selfupdate: true });
        const { watcher, dockerApi } = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            wudSelf: {
                id: SIBLING_OLD_ID,
                nextId: SIBLING_NEW_ID,
                name: 'wud',
                networkMode: 'bridge',
                running: true,
            },
            sidecar: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'sidecar',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
        });

        jest.spyOn(trigger, 'getWatcher').mockReturnValue(watcher);
        jest.spyOn(trigger, 'resolveSelfContainerId').mockResolvedValue(
            SIBLING_OLD_ID,
        );
        jest.spyOn(trigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(trigger, 'getNewImageFullName').mockImplementation(
            (_reg, c) => `org/${c.name}:1.1.0`,
        );
        const origCreate = dockerApi.createContainer;
        dockerApi.createContainer = jest.fn(async (spec) => {
            order.push(spec.name || '');
            return origCreate(spec);
        });
        jest.spyOn(trigger, 'spawnSelfUpdateHelper').mockImplementation(
            async () => {
                order.push('wud-helper');
            },
        );

        await trigger.triggerBatch([
            makeWudContainer(SIBLING_OLD_ID, 'wud'),
            makeWudContainer(PROVIDER_OLD_ID, 'vpn'),
            makeWudContainer(SIDECAR_OLD_ID, 'sidecar'),
        ]);

        // Wave 1: vpn -> Wave 2: sidecar -> Trailing Wave 3: wud self-update
        expect(order).toEqual(['vpn', 'sidecar', 'wud-helper']);
    });

    test('triggerBatch cascades an un-updatable batch dependent instead of orphaning it', async () => {
        const trigger = buildDockerTrigger();
        const { watcher, createdSpecs } = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            sidecar: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'sidecar',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
            },
        });

        jest.spyOn(trigger, 'getWatcher').mockReturnValue(watcher);
        jest.spyOn(trigger, 'resolveSelfContainerId').mockResolvedValue(
            undefined,
        );
        jest.spyOn(trigger, 'pullImage').mockResolvedValue(undefined);
        jest.spyOn(trigger, 'getNewImageFullName').mockImplementation(
            (_reg, c) => `org/${c.name}:1.1.0`,
        );

        const provider = makeWudContainer(PROVIDER_OLD_ID, 'vpn');
        const unupdatableSidecar = makeWudContainer(SIDECAR_OLD_ID, 'sidecar', {
            updateAvailable: false,
        });

        await trigger.triggerBatch([provider, unupdatableSidecar]);

        expect(createdSpecs.map((c) => c.name)).toEqual(['vpn', 'sidecar']);
        expect(createdSpecs[1].spec.HostConfig?.NetworkMode).toBe(
            `container:${PROVIDER_NEW_ID}`,
        );
    });

    test('triggerBatch does not pass a stale resolveNetworkMode to Wave 2 if Wave 1 provider fails', async () => {
        const trigger = buildDockerTrigger();
        const { watcher, createdSpecs } = buildMockDockerEnv({
            provider: {
                id: PROVIDER_OLD_ID,
                nextId: PROVIDER_NEW_ID,
                name: 'vpn',
                networkMode: 'bridge',
                running: true,
            },
            sidecar: {
                id: SIDECAR_OLD_ID,
                nextId: SIDECAR_NEW_ID,
                name: 'sidecar',
                networkMode: `container:${PROVIDER_OLD_ID}`,
                running: true,
                sameImageId: true,
            },
        });

        jest.spyOn(trigger, 'getWatcher').mockReturnValue(watcher);
        jest.spyOn(trigger, 'resolveSelfContainerId').mockResolvedValue(
            undefined,
        );
        jest.spyOn(trigger, 'pullImage').mockImplementation(
            async (_api, _auth, newImage) => {
                if (newImage.includes('vpn')) {
                    throw new Error('registry timeout');
                }
            },
        );
        jest.spyOn(trigger, 'getNewImageFullName').mockImplementation(
            (_reg, c) => `org/${c.name}:1.1.0`,
        );

        await expect(
            trigger.triggerBatch([
                makeWudContainer(PROVIDER_OLD_ID, 'vpn'),
                makeWudContainer(SIDECAR_OLD_ID, 'sidecar'),
            ]),
        ).rejects.toThrow('registry timeout');

        // Provider failed, so sidecar was NOT force-recreated onto a bogus ID
        expect(createdSpecs).toHaveLength(0);
    });
});
