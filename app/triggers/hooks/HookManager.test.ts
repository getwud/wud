import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import Dockerode from 'dockerode';
import pino, { Logger } from 'pino';
import {
    Hook,
    HookContext,
    HookManager,
    MAX_HOOK_DEPTH,
    getHooksForPhase,
    hookSchema,
    parseContainerHooks,
} from './HookManager';
import { Container, ContainerImage } from '../../model/container';
import { getState } from '../../registry';
import * as selfModule from '../providers/docker/self';

jest.mock('../../registry');

describe('HookManager', () => {
    let mockLog: Logger;

    beforeEach(() => {
        jest.clearAllMocks();
        mockLog = {
            info: jest.fn(),
            warn: jest.fn(),
            error: jest.fn(),
            debug: jest.fn(),
        } as unknown as Logger;
    });

    describe('hookSchema', () => {
        it('should validate a valid exec hook', () => {
            const { error, value } = hookSchema.validate({
                type: 'exec',
                phase: 'pre',
                command: 'echo "test"',
            });
            expect(error).toBeUndefined();
            expect(value.target).toBe('self');
            expect(value.timeout).toBe(60000);
        });

        it('should validate a valid trigger hook', () => {
            const { error, value } = hookSchema.validate({
                type: 'trigger',
                phase: 'post',
                trigger: 'slack',
                timeout: 30000,
            });
            expect(error).toBeUndefined();
            expect(value.trigger).toBe('slack');
            expect(value.timeout).toBe(30000);
        });

        it('should fail when exec hook is missing command', () => {
            const { error } = hookSchema.validate({
                type: 'exec',
                phase: 'pre',
            });
            expect(error).toBeDefined();
        });

        it('should fail when trigger hook is missing trigger', () => {
            const { error } = hookSchema.validate({
                type: 'trigger',
                phase: 'post',
            });
            expect(error).toBeDefined();
        });

        it('should fail when phase is invalid', () => {
            const { error } = hookSchema.validate({
                type: 'exec',
                phase: 'invalid',
                command: 'ls',
            });
            expect(error).toBeDefined();
        });

        it('should fail when type is invalid', () => {
            const { error } = hookSchema.validate({
                type: 'unknown',
                phase: 'pre',
                command: 'ls',
            });
            expect(error).toBeDefined();
        });
    });

    describe('parseContainerHooks', () => {
        it('should return an empty array if labels are undefined', () => {
            expect(parseContainerHooks(undefined)).toEqual([]);
        });

        it('should return an empty array if no hook labels are present', () => {
            expect(
                parseContainerHooks({ 'wud.tag.include': 'latest' }),
            ).toEqual([]);
        });

        it('should parse valid exec and trigger hooks sorted by index', () => {
            const labels = {
                'wud.hook.10.phase': 'post',
                'wud.hook.10.type': 'trigger',
                'wud.hook.10.trigger': 'slack',
                'wud.hook.2.phase': 'pre',
                'wud.hook.2.type': 'exec',
                'wud.hook.2.command': 'backup.sh',
                'wud.hook.2.target': 'db-container',
                'wud.hook.2.timeout': '120000',
            };

            const hooks = parseContainerHooks(labels);
            expect(hooks).toHaveLength(2);
            expect(hooks[0]).toEqual({
                phase: 'pre',
                type: 'exec',
                command: 'backup.sh',
                target: 'db-container',
                trigger: undefined,
                timeout: 120000,
            });
            expect(hooks[1]).toEqual({
                phase: 'post',
                type: 'trigger',
                command: undefined,
                target: 'self',
                trigger: 'slack',
                timeout: 60000,
            });
        });

        it('should skip exec hooks without command', () => {
            const labels = {
                'wud.hook.1.phase': 'pre',
                'wud.hook.1.type': 'exec',
            };
            expect(parseContainerHooks(labels)).toEqual([]);
        });

        it('should skip trigger hooks without trigger name', () => {
            const labels = {
                'wud.hook.1.phase': 'post',
                'wud.hook.1.type': 'trigger',
            };
            expect(parseContainerHooks(labels)).toEqual([]);
        });

        it('should skip hooks with invalid phase or type', () => {
            const labels = {
                'wud.hook.1.phase': 'middle',
                'wud.hook.1.type': 'exec',
                'wud.hook.1.command': 'echo 1',
                'wud.hook.2.phase': 'pre',
                'wud.hook.2.type': 'custom',
                'wud.hook.2.command': 'echo 2',
            };
            expect(parseContainerHooks(labels)).toEqual([]);
        });

        it('should ignore invalid timeout and default to 60000', () => {
            const labels = {
                'wud.hook.1.phase': 'pre',
                'wud.hook.1.type': 'exec',
                'wud.hook.1.command': 'echo test',
                'wud.hook.1.timeout': 'not-a-number',
            };
            const hooks = parseContainerHooks(labels);
            expect(hooks[0].timeout).toBe(60000);
        });
    });

    describe('getHooksForPhase', () => {
        const dummyContainer: Container = {
            id: 'c1',
            name: 'my-app',
            displayName: 'my-app',
            displayIcon: 'docker',
            status: 'running',
            watcher: 'local',
            image: {
                id: 'img1',
                registry: { name: 'docker.io', url: 'https://index.docker.io' },
                name: 'my-app',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
            updateAvailable: true,
            updateKind: {
                kind: 'tag',
                localValue: '1.0.0',
                remoteValue: '1.1.0',
            },
            labels: {
                'wud.hook.1.phase': 'pre',
                'wud.hook.1.type': 'exec',
                'wud.hook.1.command': 'echo container-pre',
                'wud.hook.2.phase': 'post',
                'wud.hook.2.type': 'exec',
                'wud.hook.2.command': 'echo container-post',
            },
        };

        it('should merge global hooks and container hooks and filter by phase', () => {
            const globalHooks: Hook[] = [
                {
                    phase: 'pre',
                    type: 'exec',
                    command: 'echo global-pre',
                },
                {
                    phase: 'post',
                    type: 'trigger',
                    trigger: 'slack',
                },
            ];

            const preHooks = getHooksForPhase(
                'pre',
                dummyContainer,
                globalHooks,
            );
            expect(preHooks).toHaveLength(2);
            expect(preHooks[0].command).toBe('echo global-pre');
            expect(preHooks[1].command).toBe('echo container-pre');

            const postHooks = getHooksForPhase(
                'post',
                dummyContainer,
                globalHooks,
            );
            expect(postHooks).toHaveLength(2);
            expect(postHooks[0].trigger).toBe('slack');
            expect(postHooks[1].command).toBe('echo container-post');
        });
    });

    describe('executeExecHook (Type A & Type B)', () => {
        let mockDockerApi: jest.Mocked<Dockerode>;
        let mockTargetContainer: {
            exec: jest.Mock;
        };
        let mockExec: {
            start: jest.Mock;
            inspect: jest.Mock;
        };

        const testContainer: Container = {
            id: 'c123',
            name: 'frontend',
            displayName: 'frontend',
            displayIcon: 'docker',
            status: 'running',
            watcher: 'local_daemon',
            image: {
                id: 'img123',
                registry: { name: 'docker.io', url: 'https://index.docker.io' },
                name: 'frontend',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
            updateAvailable: true,
            updateKind: {
                kind: 'tag',
                localValue: '1.0.0',
                remoteValue: '1.1.0',
            },
        };

        beforeEach(() => {
            mockExec = {
                start: jest.fn(),
                inspect: jest.fn().mockResolvedValue({
                    Running: false,
                    ExitCode: 0,
                }),
            };

            mockTargetContainer = {
                exec: jest.fn().mockResolvedValue(mockExec),
            };

            mockDockerApi = {
                getContainer: jest.fn().mockReturnValue(mockTargetContainer),
                modem: {
                    demuxStream: jest.fn(
                        (
                            stream: PassThrough,
                            stdout: PassThrough,
                            stderr: PassThrough,
                        ) => {
                            stream.on('data', (chunk) => {
                                stdout.write(chunk);
                            });
                        },
                    ),
                },
            } as unknown as jest.Mocked<Dockerode>;
        });

        it('should execute Type A hook targeting self container and pass environment variables', async () => {
            const stream = new PassThrough();
            mockExec.start.mockResolvedValue(stream);

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'npm run test',
                target: 'self',
            };

            const runPromise = HookManager.runHooks(
                'pre',
                testContainer,
                [hook],
                context,
            );

            // Emit output then end
            stream.write('all tests passed');
            stream.end();

            await runPromise;

            expect(mockDockerApi.getContainer).toHaveBeenCalledWith('c123');
            expect(mockTargetContainer.exec).toHaveBeenCalledWith(
                expect.objectContaining({
                    Cmd: ['sh', '-c', 'npm run test'],
                    Env: [
                        'WUD_CONTAINER_NAME=frontend',
                        'WUD_CONTAINER_ID=c123',
                        'WUD_IMAGE_NAME=frontend',
                        'WUD_IMAGE_REGISTRY=docker.io',
                        'WUD_IMAGE_OLD_TAG=1.0.0',
                        'WUD_IMAGE_NEW_TAG=1.1.0',
                        'WUD_IMAGE_OLD=frontend:1.0.0',
                        'WUD_IMAGE_NEW=frontend:1.1.0',
                        'WUD_WATCHER_NAME=local_daemon',
                        'WUD_TRIGGER_NAME=docker_local',
                        'WUD_HOOK_PHASE=pre',
                    ],
                }),
            );
            expect(mockLog.info).toHaveBeenCalledWith(
                expect.stringContaining('all tests passed'),
            );
        });

        it('should format WUD_IMAGE_NEW with @ when update is a digest', async () => {
            const stream = new PassThrough();
            mockExec.start.mockResolvedValue(stream);

            const digestContainer: Container = {
                ...testContainer,
                updateKind: {
                    kind: 'digest',
                    localValue:
                        'sha256:9a82d5773ccfcb73ba341619fd44790a30750731568c25a6e070c2c44aa30bde',
                    remoteValue:
                        'sha256:6cdd479147e4d2f1f853c7205ead7e2a0b0ccbad6e3ff0986e01936cbd179c17',
                },
            };

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'echo test',
                target: 'self',
            };

            const runPromise = HookManager.runHooks(
                'pre',
                digestContainer,
                [hook],
                context,
            );
            stream.end();
            await runPromise;

            expect(mockTargetContainer.exec).toHaveBeenCalledWith(
                expect.objectContaining({
                    Env: expect.arrayContaining([
                        'WUD_IMAGE_NAME=frontend',
                        'WUD_IMAGE_REGISTRY=docker.io',
                        'WUD_IMAGE_OLD=frontend:1.0.0',
                        'WUD_IMAGE_NEW=frontend@sha256:6cdd479147e4d2f1f853c7205ead7e2a0b0ccbad6e3ff0986e01936cbd179c17',
                        'WUD_IMAGE_NEW_TAG=sha256:6cdd479147e4d2f1f853c7205ead7e2a0b0ccbad6e3ff0986e01936cbd179c17',
                    ]),
                }),
            );
        });

        it('should handle container with missing image and tag properties gracefully', async () => {
            const stream = new PassThrough();
            mockExec.start.mockResolvedValue(stream);

            const emptyImageContainer: Container = {
                ...testContainer,
                image: undefined as unknown as ContainerImage,
                updateKind: undefined,
                result: undefined,
            };

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'echo test',
                target: 'self',
            };

            const runPromise = HookManager.runHooks(
                'pre',
                emptyImageContainer,
                [hook],
                context,
            );
            stream.end();
            await runPromise;

            expect(mockTargetContainer.exec).toHaveBeenCalledWith(
                expect.objectContaining({
                    Env: expect.arrayContaining([
                        'WUD_IMAGE_NAME=',
                        'WUD_IMAGE_REGISTRY=',
                        'WUD_IMAGE_OLD_TAG=',
                        'WUD_IMAGE_NEW_TAG=',
                        'WUD_IMAGE_OLD=',
                        'WUD_IMAGE_NEW=',
                    ]),
                }),
            );
        });

        it('should format WUD_IMAGE_OLD and WUD_IMAGE_NEW with name only when tags are empty', async () => {
            const stream = new PassThrough();
            mockExec.start.mockResolvedValue(stream);

            const untaggedContainer: Container = {
                ...testContainer,
                image: {
                    ...testContainer.image,
                    tag: { value: '', semver: false },
                },
                updateKind: undefined,
                result: undefined,
            };

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'echo test',
                target: 'self',
            };

            const runPromise = HookManager.runHooks(
                'pre',
                untaggedContainer,
                [hook],
                context,
            );
            stream.end();
            await runPromise;

            expect(mockTargetContainer.exec).toHaveBeenCalledWith(
                expect.objectContaining({
                    Env: expect.arrayContaining([
                        'WUD_IMAGE_NAME=frontend',
                        'WUD_IMAGE_OLD=frontend',
                        'WUD_IMAGE_NEW=frontend',
                    ]),
                }),
            );
        });

        it('should execute Type B hook targeting another container by name', async () => {
            const stream = new PassThrough();
            mockExec.start.mockResolvedValue(stream);

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
                selfContainerId:
                    'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'pg_dump -U root db > /tmp/backup.sql',
                target: 'postgres-db',
            };

            const runPromise = HookManager.runHooks(
                'pre',
                testContainer,
                [hook],
                context,
            );
            stream.end();

            await runPromise;

            expect(mockDockerApi.getContainer).toHaveBeenCalledWith(
                'postgres-db',
            );
        });

        it('should handle stream data without modem demuxStream', async () => {
            delete (mockDockerApi as unknown as { modem?: unknown }).modem;

            const stream = new PassThrough();
            mockExec.start.mockResolvedValue(stream);

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'post',
                type: 'exec',
                command: 'echo "done"',
            };

            const runPromise = HookManager.runHooks(
                'post',
                testContainer,
                [hook],
                context,
            );
            stream.write('done\n');
            stream.end();

            await runPromise;

            expect(mockLog.info).toHaveBeenCalledWith(
                expect.stringContaining('done'),
            );
        });

        it('should throw an error if command exits with non-zero exit code', async () => {
            const stream = new PassThrough();
            mockExec.start.mockResolvedValue(stream);
            mockExec.inspect.mockResolvedValue({
                Running: false,
                ExitCode: 1,
            });

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'exit 1',
            };

            const runPromise = HookManager.runHooks(
                'pre',
                testContainer,
                [hook],
                context,
            );
            stream.end();

            await expect(runPromise).rejects.toThrow(
                'Hook command failed with exit code 1: exit 1',
            );
        });

        it('should log stderr if command failed with stderr output', async () => {
            const stream = new PassThrough();
            mockExec.start.mockResolvedValue(stream);
            mockExec.inspect.mockResolvedValue({
                Running: false,
                ExitCode: 2,
            });

            // Mock modem demux to write to stderr
            mockDockerApi.modem.demuxStream = jest.fn(
                (stream, stdout, stderr) => {
                    stream.on('data', (chunk) => stderr.write(chunk));
                },
            );

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'bad_command',
            };

            const runPromise = HookManager.runHooks(
                'pre',
                testContainer,
                [hook],
                context,
            );
            stream.write('fatal error\n');
            stream.end();

            await expect(runPromise).rejects.toThrow(
                'Hook command failed with exit code 2: bad_command\nStderr: fatal error',
            );
            expect(mockLog.warn).toHaveBeenCalledWith(
                expect.stringContaining('fatal error'),
            );
        });

        it('should throw when stream emits an error', async () => {
            const stream = new PassThrough();
            mockExec.start.mockImplementation(async () => {
                setImmediate(() => {
                    stream.emit(
                        'error',
                        new Error('Docker socket disconnected'),
                    );
                });
                return stream;
            });

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'echo 1',
            };

            await expect(
                HookManager.runHooks('pre', testContainer, [hook], context),
            ).rejects.toThrow('Docker socket disconnected');
        });

        it('should timeout when exec command exceeds timeout limit', async () => {
            const stream = new PassThrough();
            stream.destroy = jest.fn();
            mockExec.start.mockResolvedValue(stream);

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'sleep 100',
                timeout: 50,
            };

            await expect(
                HookManager.runHooks('pre', testContainer, [hook], context),
            ).rejects.toThrow('Hook command timed out after 50ms: sleep 100');
            expect(stream.destroy).toHaveBeenCalled();
        });

        it('should throw if dockerApi is missing when running exec hook', async () => {
            const context: HookContext = {
                triggerName: 'docker_local',
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'echo 1',
            };

            await expect(
                HookManager.runPreHooks(testContainer, [hook], context),
            ).rejects.toThrow(
                'Docker API is required to execute pre-update exec hook',
            );
        });

        it('should poll inspect when inspect returns Running=true initially', async () => {
            const stream = new PassThrough();
            mockExec.start.mockImplementation(async () => {
                setImmediate(() => stream.end());
                return stream;
            });

            let inspectCount = 0;
            mockExec.inspect.mockImplementation(async () => {
                inspectCount++;
                if (inspectCount === 1) {
                    return { Running: true, ExitCode: 0 };
                }
                return { Running: false, ExitCode: 0 };
            });

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'echo 1',
            };

            await HookManager.runHooks('pre', testContainer, [hook], context);
            expect(inspectCount).toBe(2);
        });
        it('should run failure hooks properly', async () => {
            const stream = new PassThrough();
            mockExec.start.mockImplementation(async () => {
                setImmediate(() => stream.end());
                return stream;
            });

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'failure',
                type: 'exec',
                command: 'echo failed',
            };

            await HookManager.runFailureHooks(testContainer, [hook], context);

            expect(mockDockerApi.getContainer).toHaveBeenCalledWith(
                testContainer.id,
            );
            expect(mockExec.start).toHaveBeenCalled();
        });

        it('should run rollback hooks properly', async () => {
            const stream = new PassThrough();
            mockExec.start.mockImplementation(async () => {
                setImmediate(() => stream.end());
                return stream;
            });

            const context: HookContext = {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'rollback',
                type: 'exec',
                command: 'echo rollback',
            };

            await HookManager.runRollbackHooks(testContainer, [hook], context);

            expect(mockDockerApi.getContainer).toHaveBeenCalledWith(
                testContainer.id,
            );
            expect(mockExec.start).toHaveBeenCalled();
        });
    });

    describe('executeTriggerHook (Type C)', () => {
        const testContainer: Container = {
            id: 'c456',
            name: 'api',
            displayName: 'api',
            displayIcon: 'docker',
            status: 'running',
            watcher: 'local',
            image: {
                id: 'img456',
                registry: { name: 'docker.io', url: 'https://index.docker.io' },
                name: 'api',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
            updateAvailable: true,
            updateKind: {
                kind: 'tag',
                localValue: '1.0.0',
                remoteValue: '1.0.1',
            },
        };

        it('should find trigger by key and execute with enriched hook context', async () => {
            const mockTrigger = {
                name: 'slack',
                type: 'slack',
                trigger: jest.fn().mockResolvedValue(undefined),
            };

            (getState as jest.Mock).mockReturnValue({
                trigger: {
                    slack: mockTrigger,
                },
            });

            const context: HookContext = {
                triggerName: 'docker_local',
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'post',
                type: 'trigger',
                trigger: 'slack',
            };

            await HookManager.runPostHooks(testContainer, [hook], context);

            expect(mockTrigger.trigger).toHaveBeenCalledWith(
                expect.objectContaining({
                    name: 'api',
                    result: expect.objectContaining({
                        hook: {
                            phase: 'post',
                            parentTrigger: 'docker_local',
                        },
                    }),
                }),
            );
        });

        it('should find trigger by suffix/type when key does not match directly', async () => {
            const mockTrigger = {
                name: 'myslack',
                type: 'slack',
                trigger: jest.fn().mockResolvedValue(undefined),
            };

            (getState as jest.Mock).mockReturnValue({
                trigger: {
                    'slack.myslack': mockTrigger,
                },
            });

            const context: HookContext = {
                triggerName: 'docker_local',
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'post',
                type: 'trigger',
                trigger: 'myslack',
            };

            await HookManager.runPostHooks(testContainer, [hook], context);
            expect(mockTrigger.trigger).toHaveBeenCalled();
        });

        it('should throw an error when trigger is not found', async () => {
            (getState as jest.Mock).mockReturnValue({
                trigger: {},
            });

            const context: HookContext = {
                triggerName: 'docker_local',
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'post',
                type: 'trigger',
                trigger: 'missing_trigger',
            };

            await expect(
                HookManager.runPostHooks(testContainer, [hook], context),
            ).rejects.toThrow("Trigger 'missing_trigger' not found");
        });

        it('should timeout when chained trigger hangs', async () => {
            jest.useFakeTimers();

            const mockTrigger = {
                name: 'slow_trigger',
                type: 'webhook',
                trigger: jest.fn().mockReturnValue(new Promise(() => {})),
            };

            (getState as jest.Mock).mockReturnValue({
                trigger: {
                    slow_trigger: mockTrigger,
                },
            });

            const context: HookContext = {
                triggerName: 'docker_local',
                log: mockLog,
            };

            const hook: Hook = {
                phase: 'pre',
                type: 'trigger',
                trigger: 'slow_trigger',
                timeout: 300,
            };

            const runPromise = HookManager.runPreHooks(
                testContainer,
                [hook],
                context,
            );

            jest.advanceTimersByTime(301);

            await expect(runPromise).rejects.toThrow(
                "Trigger hook 'slow_trigger' timed out after 300ms",
            );

            jest.useRealTimers();
        });
    });

    describe('Quality gate and empty hooks', () => {
        it('should do nothing if no hooks match the phase', async () => {
            const context: HookContext = {
                triggerName: 'docker_local',
                log: mockLog,
            };

            const dummyContainer: Container = {
                id: 'c1',
                name: 'app',
                displayName: 'app',
                displayIcon: 'docker',
                status: 'running',
                watcher: 'local',
                image: {
                    id: 'img1',
                    registry: { name: 'docker.io', url: 'https://docker.io' },
                    name: 'app',
                    tag: { value: '1.0.0', semver: true },
                    digest: { watch: false },
                    architecture: 'amd64',
                    os: 'linux',
                },
                updateAvailable: true,
                updateKind: { kind: 'tag' },
            };

            await expect(
                HookManager.runPreHooks(dummyContainer, undefined, context),
            ).resolves.toBeUndefined();
            expect(mockLog.info).not.toHaveBeenCalled();
        });
    });

    describe('self-container exec hook guard', () => {
        const wudFullId =
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
        const wudShortId = 'aaaaaaaaaaaa';
        const otherFullId =
            'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

        const baseContainer: Container = {
            id: otherFullId,
            name: 'frontend',
            displayName: 'frontend',
            displayIcon: 'docker',
            status: 'running',
            watcher: 'local',
            image: {
                id: 'img1',
                registry: { name: 'docker.io', url: 'https://docker.io' },
                name: 'frontend',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
            updateAvailable: true,
            updateKind: {
                kind: 'tag',
                localValue: '1.0.0',
                remoteValue: '1.1.0',
            },
        };

        it('should refuse exec hook targeting WUD by container name resolved via inspect()', async () => {
            const mockTarget = {
                inspect: jest.fn().mockResolvedValue({ Id: wudFullId }),
                exec: jest.fn(),
            };
            const mockDockerApi = {
                getContainer: jest.fn().mockReturnValue(mockTarget),
            } as unknown as Dockerode;

            const hook: Hook = {
                phase: 'pre',
                type: 'exec',
                command: 'id',
                target: 'wud',
            };

            await expect(
                HookManager.runPreHooks(baseContainer, [hook], {
                    triggerName: 'docker_local',
                    dockerApi: mockDockerApi,
                    log: mockLog,
                    selfContainerId: wudFullId,
                }),
            ).rejects.toThrow(
                "Refusing to execute pre-update exec hook targeting WUD's own container (wud)",
            );

            expect(mockDockerApi.getContainer).toHaveBeenCalledWith('wud');
            expect(mockTarget.inspect).toHaveBeenCalled();
            expect(mockTarget.exec).not.toHaveBeenCalled();
        });

        it('should refuse exec hook targeting WUD by short or full self container ID', async () => {
            const mockTarget = {
                exec: jest.fn(),
            };
            const mockDockerApi = {
                getContainer: jest.fn().mockReturnValue(mockTarget),
            } as unknown as Dockerode;

            for (const targetId of [wudShortId, wudFullId]) {
                await expect(
                    HookManager.runPostHooks(
                        baseContainer,
                        [
                            {
                                phase: 'post',
                                type: 'exec',
                                command: 'whoami',
                                target: targetId,
                            },
                        ],
                        {
                            triggerName: 'docker_local',
                            dockerApi: mockDockerApi,
                            log: mockLog,
                            selfContainerId: wudFullId,
                        },
                    ),
                ).rejects.toThrow(
                    `Refusing to execute post-update exec hook targeting WUD's own container (${targetId})`,
                );
            }

            expect(mockTarget.exec).not.toHaveBeenCalled();
        });

        it('should refuse exec hook with target="self" when container itself is WUD', async () => {
            const mockTarget = {
                inspect: jest.fn().mockResolvedValue({ Id: wudFullId }),
                exec: jest.fn(),
            };
            const mockDockerApi = {
                getContainer: jest.fn().mockReturnValue(mockTarget),
            } as unknown as Dockerode;

            const wudContainer: Container = {
                ...baseContainer,
                id: wudFullId,
                name: 'wud',
            };

            await expect(
                HookManager.runPreHooks(
                    wudContainer,
                    [
                        {
                            phase: 'pre',
                            type: 'exec',
                            command: 'env',
                            target: 'self',
                        },
                    ],
                    {
                        triggerName: 'docker_local',
                        dockerApi: mockDockerApi,
                        log: mockLog,
                        selfContainerId: wudFullId,
                    },
                ),
            ).rejects.toThrow(
                `Refusing to execute pre-update exec hook targeting WUD's own container (${wudFullId})`,
            );

            expect(mockTarget.exec).not.toHaveBeenCalled();
        });

        it('should allow exec hook on a non-self container when inspect resolves to another ID', async () => {
            const stream = new PassThrough();
            const mockExec = {
                start: jest.fn().mockResolvedValue(stream),
                inspect: jest.fn().mockResolvedValue({
                    Running: false,
                    ExitCode: 0,
                }),
            };
            const mockTarget = {
                inspect: jest.fn().mockResolvedValue({ Id: otherFullId }),
                exec: jest.fn().mockResolvedValue(mockExec),
            };
            const mockDockerApi = {
                getContainer: jest.fn().mockReturnValue(mockTarget),
                modem: {
                    demuxStream: jest.fn(
                        (
                            s: PassThrough,
                            stdout: PassThrough,
                            _stderr: PassThrough,
                        ) => {
                            s.on('data', (chunk) => stdout.write(chunk));
                        },
                    ),
                },
            } as unknown as Dockerode;

            const runPromise = HookManager.runPreHooks(
                baseContainer,
                [
                    {
                        phase: 'pre',
                        type: 'exec',
                        command: 'echo ok',
                        target: 'frontend',
                    },
                ],
                {
                    triggerName: 'docker_local',
                    dockerApi: mockDockerApi,
                    log: mockLog,
                    selfContainerId: wudFullId,
                },
            );

            stream.write('ok');
            stream.end();

            await expect(runPromise).resolves.toBeUndefined();
            expect(mockTarget.inspect).toHaveBeenCalled();
            expect(mockTarget.exec).toHaveBeenCalledTimes(1);
        });
    });

    describe('hook provenance, policy gates, fail-closed self-guard, and trigger restrictions (GHSA-x5cq-6mj7-75v9)', () => {
        const wudFullId =
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
        const appFullId =
            'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
        const otherFullId =
            'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';

        const createContainerWithLabels = (
            labels: Record<string, string>,
        ): Container => ({
            id: appFullId,
            name: 'frontend',
            displayName: 'frontend',
            displayIcon: 'docker',
            status: 'running',
            watcher: 'local',
            image: {
                id: 'img1',
                registry: { name: 'docker.io', url: 'https://docker.io' },
                name: 'frontend',
                tag: { value: '1.0.0', semver: true },
                digest: { watch: false },
                architecture: 'amd64',
                os: 'linux',
            },
            updateAvailable: true,
            updateKind: {
                kind: 'tag',
                localValue: '1.0.0',
                remoteValue: '1.1.0',
            },
            labels,
        });

        const createExecDockerApi = (targetId = appFullId) => {
            const mockExec = {
                start: jest.fn().mockImplementation(async () => {
                    const stream = new PassThrough();
                    setImmediate(() => stream.end());
                    return stream;
                }),
                inspect: jest.fn().mockResolvedValue({
                    Running: false,
                    ExitCode: 0,
                }),
            };
            const mockTarget = {
                inspect: jest.fn().mockResolvedValue({ Id: targetId }),
                exec: jest.fn().mockResolvedValue(mockExec),
            };
            const mockDockerApi = {
                getContainer: jest.fn().mockReturnValue(mockTarget),
                modem: {
                    demuxStream: jest.fn(
                        (
                            s: PassThrough,
                            stdout: PassThrough,
                            _stderr: PassThrough,
                        ) => {
                            s.on('data', (chunk) => stdout.write(chunk));
                        },
                    ),
                },
            } as unknown as Dockerode;
            return { mockDockerApi, mockTarget, mockExec };
        };

        afterEach(() => {
            jest.restoreAllMocks();
        });

        it('tags global hooks as source="global" and container label hooks as source="label"', () => {
            const container = createContainerWithLabels({
                'wud.hook.1.phase': 'pre',
                'wud.hook.1.type': 'exec',
                'wud.hook.1.command': 'echo label',
            });
            const hooks = getHooksForPhase('pre', container, [
                {
                    phase: 'pre',
                    type: 'exec',
                    command: 'echo global',
                    // Even if someone tried to tamper with source, getHooksForPhase enforces it
                    source: 'label',
                },
            ]);
            expect(hooks).toHaveLength(2);
            expect(hooks[0].source).toBe('global');
            expect(hooks[1].source).toBe('label');
        });

        it('rejects unknown source property in hookSchema', () => {
            const { error } = hookSchema.validate({
                type: 'exec',
                phase: 'pre',
                command: 'echo hi',
                source: 'global',
            });
            expect(error).toBeDefined();
        });

        it('skips label hooks when allowLabelHooks is false while still running global hooks', async () => {
            const { mockDockerApi, mockTarget } = createExecDockerApi();
            const container = createContainerWithLabels({
                'wud.hook.1.phase': 'pre',
                'wud.hook.1.type': 'exec',
                'wud.hook.1.command': 'echo label-blocked',
            });

            await HookManager.runPreHooks(
                container,
                [
                    {
                        phase: 'pre',
                        type: 'exec',
                        command: 'echo global-allowed',
                    },
                ],
                {
                    triggerName: 'docker_local',
                    dockerApi: mockDockerApi,
                    log: mockLog,
                    selfContainerId: wudFullId,
                    labelProvenanceVerified: true,
                    allowLabelHooks: false,
                },
            );

            expect(mockTarget.exec).toHaveBeenCalledTimes(1);
            expect(mockTarget.exec).toHaveBeenCalledWith(
                expect.objectContaining({
                    Cmd: ['sh', '-c', 'echo global-allowed'],
                }),
            );
            expect(mockLog.warn).toHaveBeenCalledWith(
                expect.stringContaining('label hooks are disabled'),
            );
        });

        it('refuses label hooks fail-closed when labelProvenanceVerified is not true', async () => {
            const { mockDockerApi, mockTarget } = createExecDockerApi();
            const container = createContainerWithLabels({
                'wud.hook.1.phase': 'pre',
                'wud.hook.1.type': 'exec',
                'wud.hook.1.command': 'echo unverified',
            });

            await expect(
                HookManager.runPreHooks(container, undefined, {
                    triggerName: 'docker_local',
                    dockerApi: mockDockerApi,
                    log: mockLog,
                    selfContainerId: wudFullId,
                    labelProvenanceVerified: false,
                }),
            ).rejects.toThrow('container label provenance was not verified');
            expect(mockTarget.exec).not.toHaveBeenCalled();
        });

        it('blocks cross-container label exec hooks by default (allowCrossContainerHooks=false) while allowing global cross-container hooks', async () => {
            const { mockDockerApi, mockTarget } =
                createExecDockerApi(otherFullId);
            const container = createContainerWithLabels({
                'wud.hook.1.phase': 'pre',
                'wud.hook.1.type': 'exec',
                'wud.hook.1.target': 'postgres-db',
                'wud.hook.1.command': 'pg_dump',
            });

            await expect(
                HookManager.runPreHooks(container, undefined, {
                    triggerName: 'docker_local',
                    dockerApi: mockDockerApi,
                    log: mockLog,
                    selfContainerId: wudFullId,
                    labelProvenanceVerified: true,
                    allowCrossContainerHooks: false,
                }),
            ).rejects.toThrow('set allowcrosscontainerhooks=true');
            expect(mockTarget.exec).not.toHaveBeenCalled();

            // Global cross-container hook still works when allowCrossContainerHooks=false
            await HookManager.runPreHooks(
                createContainerWithLabels({}),
                [
                    {
                        phase: 'pre',
                        type: 'exec',
                        target: 'postgres-db',
                        command: 'pg_dump',
                    },
                ],
                {
                    triggerName: 'docker_local',
                    dockerApi: mockDockerApi,
                    log: mockLog,
                    selfContainerId: wudFullId,
                    labelProvenanceVerified: true,
                    allowCrossContainerHooks: false,
                },
            );
            expect(mockTarget.exec).toHaveBeenCalledTimes(1);
        });

        it('permits cross-container label exec hooks when allowCrossContainerHooks=true and provenance is verified', async () => {
            const { mockDockerApi, mockTarget } =
                createExecDockerApi(otherFullId);
            const container = createContainerWithLabels({
                'wud.hook.1.phase': 'pre',
                'wud.hook.1.type': 'exec',
                'wud.hook.1.target': 'postgres-db',
                'wud.hook.1.command': 'pg_dump',
            });

            await HookManager.runPreHooks(container, undefined, {
                triggerName: 'docker_local',
                dockerApi: mockDockerApi,
                log: mockLog,
                selfContainerId: wudFullId,
                labelProvenanceVerified: true,
                allowCrossContainerHooks: true,
            });
            expect(mockTarget.exec).toHaveBeenCalledTimes(1);
        });

        it('fails closed when selfId is undefined: refuses cross-container exec unconditionally and refuses self-target inside container', async () => {
            jest.spyOn(selfModule, 'getSelfContainerId').mockResolvedValue(
                undefined,
            );
            const runningSpy = jest
                .spyOn(selfModule, 'isRunningInContainer')
                .mockReturnValue(false);

            const { mockDockerApi, mockTarget } =
                createExecDockerApi(otherFullId);
            const container = createContainerWithLabels({});

            // Cross-container refused even when not in container
            await expect(
                HookManager.runPreHooks(
                    container,
                    [
                        {
                            phase: 'pre',
                            type: 'exec',
                            target: 'postgres-db',
                            command: 'id',
                        },
                    ],
                    {
                        triggerName: 'docker_local',
                        dockerApi: mockDockerApi,
                        log: mockLog,
                    },
                ),
            ).rejects.toThrow("unable to resolve WUD's own container id");

            // Self-target allowed on bare metal (isRunningInContainer() === false)
            await HookManager.runPreHooks(
                container,
                [
                    {
                        phase: 'pre',
                        type: 'exec',
                        target: 'self',
                        command: 'echo bare-metal',
                    },
                ],
                {
                    triggerName: 'docker_local',
                    dockerApi: mockDockerApi,
                    log: mockLog,
                },
            );
            expect(mockTarget.exec).toHaveBeenCalledTimes(1);

            // Self-target REFUSED when running in container with unknown selfId
            runningSpy.mockReturnValue(true);
            await expect(
                HookManager.runPreHooks(
                    container,
                    [
                        {
                            phase: 'pre',
                            type: 'exec',
                            target: 'self',
                            command: 'echo container-unknown-self',
                        },
                    ],
                    {
                        triggerName: 'docker_local',
                        dockerApi: mockDockerApi,
                        log: mockLog,
                    },
                ),
            ).rejects.toThrow(
                'WUD is running in a container whose id could not be resolved',
            );
            expect(mockTarget.exec).toHaveBeenCalledTimes(1);
        });

        it('refuses exec hook when target inspect returns no Id for a named target', async () => {
            const mockTarget = {
                inspect: jest.fn().mockResolvedValue({}),
                exec: jest.fn(),
            };
            const mockDockerApi = {
                getContainer: jest.fn().mockReturnValue(mockTarget),
            } as unknown as Dockerode;

            await expect(
                HookManager.runPreHooks(
                    createContainerWithLabels({}),
                    [
                        {
                            phase: 'pre',
                            type: 'exec',
                            target: 'postgres-db',
                            command: 'id',
                        },
                    ],
                    {
                        triggerName: 'docker_local',
                        dockerApi: mockDockerApi,
                        log: mockLog,
                        selfContainerId: wudFullId,
                    },
                ),
            ).rejects.toThrow('unable to verify target container id');
            expect(mockTarget.exec).not.toHaveBeenCalled();
        });

        it('blocks label type=trigger hooks targeting command, docker, dockercompose, or nomad triggers', async () => {
            const triggers = {
                'command.shell': {
                    name: 'shell',
                    type: 'command',
                    supportsSimulation: () => false,
                    isMutating: () => false,
                    isTriggerEnabled: () => true,
                    trigger: jest.fn(),
                },
                'docker.local': {
                    name: 'local',
                    type: 'docker',
                    supportsSimulation: () => false,
                    isMutating: () => true,
                    isTriggerEnabled: () => true,
                    trigger: jest.fn(),
                },
                'dockercompose.stack': {
                    name: 'stack',
                    type: 'dockercompose',
                    supportsSimulation: () => false,
                    isMutating: () => true,
                    isTriggerEnabled: () => true,
                    trigger: jest.fn(),
                },
                'nomad.cluster': {
                    name: 'cluster',
                    type: 'nomad',
                    supportsSimulation: () => false,
                    isMutating: () => true,
                    isTriggerEnabled: () => true,
                    trigger: jest.fn(),
                },
            };
            (getState as jest.Mock).mockReturnValue({ trigger: triggers });

            for (const target of [
                'command.shell',
                'docker.local',
                'dockercompose.stack',
                'nomad.cluster',
            ]) {
                const container = createContainerWithLabels({
                    'wud.hook.1.phase': 'post',
                    'wud.hook.1.type': 'trigger',
                    'wud.hook.1.trigger': target,
                });

                await expect(
                    HookManager.runPostHooks(container, undefined, {
                        triggerName: 'docker_other',
                        log: mockLog,
                        labelProvenanceVerified: true,
                    }),
                ).rejects.toThrow('non-notification trigger');
            }

            Object.values(triggers).forEach((t) =>
                expect(t.trigger).not.toHaveBeenCalled(),
            );
        });

        it('blocks label type=trigger hooks targeting notification triggers disabled for the container and allows enabled ones', async () => {
            const disabledSlack = {
                name: 'slack_private',
                type: 'slack',
                supportsSimulation: () => true,
                isMutating: () => false,
                isTriggerEnabled: jest.fn().mockReturnValue(false),
                trigger: jest.fn().mockResolvedValue(undefined),
            };
            const enabledSlack = {
                name: 'slack_public',
                type: 'slack',
                supportsSimulation: () => true,
                isMutating: () => false,
                isTriggerEnabled: jest.fn().mockReturnValue(true),
                trigger: jest.fn().mockResolvedValue(undefined),
            };
            (getState as jest.Mock).mockReturnValue({
                trigger: {
                    'slack.slack_private': disabledSlack,
                    'slack.slack_public': enabledSlack,
                },
            });

            const containerDisabled = createContainerWithLabels({
                'wud.hook.1.phase': 'post',
                'wud.hook.1.type': 'trigger',
                'wud.hook.1.trigger': 'slack.slack_private',
            });
            await expect(
                HookManager.runPostHooks(containerDisabled, undefined, {
                    triggerName: 'docker_local',
                    log: mockLog,
                    labelProvenanceVerified: true,
                }),
            ).rejects.toThrow('trigger is not enabled for container');
            expect(disabledSlack.trigger).not.toHaveBeenCalled();

            const containerEnabled = createContainerWithLabels({
                'wud.hook.1.phase': 'post',
                'wud.hook.1.type': 'trigger',
                'wud.hook.1.trigger': 'slack.slack_public',
            });
            await HookManager.runPostHooks(containerEnabled, undefined, {
                triggerName: 'docker_local',
                log: mockLog,
                labelProvenanceVerified: true,
            });
            expect(enabledSlack.isTriggerEnabled).toHaveBeenCalledWith(
                containerEnabled,
            );
            expect(enabledSlack.trigger).toHaveBeenCalledTimes(1);
        });

        it('enforces hookDepth recursion limit and cycle detection on chained triggers', async () => {
            const cyclicTrigger = {
                name: 'docker_local',
                type: 'docker',
                trigger: jest.fn().mockResolvedValue(undefined),
            };
            const chainedB = {
                name: 'trig_b',
                type: 'slack',
                trigger: jest.fn(async (c: Container) => {
                    await HookManager.runPostHooks(
                        c,
                        [
                            {
                                phase: 'post',
                                type: 'trigger',
                                trigger: 'trig_a',
                            },
                        ],
                        { triggerName: 'trig_b', log: mockLog },
                    );
                }),
            };
            const chainedA = {
                name: 'trig_a',
                type: 'slack',
                trigger: jest.fn(async (c: Container) => {
                    await HookManager.runPostHooks(
                        c,
                        [
                            {
                                phase: 'post',
                                type: 'trigger',
                                trigger: 'trig_b',
                            },
                        ],
                        { triggerName: 'trig_a', log: mockLog },
                    );
                }),
            };

            (getState as jest.Mock).mockReturnValue({
                trigger: {
                    docker_local: cyclicTrigger,
                    trig_a: chainedA,
                    trig_b: chainedB,
                },
            });

            const container = createContainerWithLabels({});

            // Direct self-cycle
            await expect(
                HookManager.runPostHooks(
                    container,
                    [
                        {
                            phase: 'post',
                            type: 'trigger',
                            trigger: 'docker_local',
                        },
                    ],
                    { triggerName: 'docker_local', log: mockLog },
                ),
            ).rejects.toThrow('trigger cycle detected');

            // Indirect A -> B -> A cycle via AsyncLocalStorage
            await expect(
                HookManager.runPostHooks(
                    container,
                    [{ phase: 'post', type: 'trigger', trigger: 'trig_a' }],
                    { triggerName: 'docker_root', log: mockLog },
                ),
            ).rejects.toThrow('trigger cycle detected');

            // Explicit max depth exceeded
            await expect(
                HookManager.runPostHooks(
                    container,
                    [{ phase: 'post', type: 'trigger', trigger: 'trig_a' }],
                    {
                        triggerName: 'docker_root',
                        log: mockLog,
                        hookDepth: MAX_HOOK_DEPTH,
                    },
                ),
            ).rejects.toThrow('maximum hook recursion depth');
        });
    });
});
