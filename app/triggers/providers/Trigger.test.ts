// @ts-nocheck
import { ValidationError } from 'joi';
import * as event from '../../event';
import * as storeContainer from '../../store/container';
import log from '../../log';
import Trigger from './Trigger';

jest.mock('../../log');
jest.mock('../../event');
jest.mock('../../prometheus/trigger', () => ({
    getTriggerCounter: () => ({
        inc: () => ({}),
    }),
}));

let trigger;

const configurationValid = {
    threshold: 'all',
    once: true,
    mode: 'simple',
    auto: true,
    simpletitle:
        'New ${container.updateKind.kind} found for container ${container.name}',

    simplebody:
        'Container ${container.name} running with ${container.updateKind.kind} ${container.updateKind.localValue} can be updated to ${container.updateKind.kind} ${container.updateKind.remoteValue}${container.result && container.result.link ? "\\n" + container.result.link : ""}',

    batchtitle: '${containers.length} updates available',
    includebydefault: true,
    ondigest: true,
};

beforeEach(async () => {
    jest.resetAllMocks();
    trigger = new Trigger();
    trigger.log = log;
    trigger.configuration = { ...configurationValid };
});

test('validateConfiguration should return validated configuration when valid', async () => {
    const validatedConfiguration =
        trigger.validateConfiguration(configurationValid);
    expect(validatedConfiguration).toStrictEqual({
        ...configurationValid,
        preload: false,
        rollbacktitle: Trigger.DEFAULT_ROLLBACK_TITLE,
        events: ['available'],
        successtitle: 'Update SUCCESS for ${container.name}',
        successbody:
            'Container ${container.name} has been successfully updated.',
        failuretitle: 'Update FAILED for ${container.name}',
        failurebody: 'Container ${container.name} update failed: ${error}',
        rollbackbody: Trigger.DEFAULT_ROLLBACK_BODY,
        checkfailuretitle: Trigger.DEFAULT_CHECK_FAILURE_TITLE,
        checkfailurebody: Trigger.DEFAULT_CHECK_FAILURE_BODY,
        checkfailurebatchtitle: Trigger.DEFAULT_CHECK_FAILURE_BATCH_TITLE,
    });
});

test('validateConfiguration should throw error when invalid', async () => {
    const configuration = {
        url: 'git://xxx.com',
    };
    expect(() => {
        trigger.validateConfiguration(configuration);
    }).toThrow(ValidationError);
});

test('init should register to container report when simple mode enabled', async () => {
    const spy = jest.spyOn(event, 'registerContainerReport');
    await trigger.init();
    expect(spy).toHaveBeenCalled();
});

test('init should register to container reports when batch mode enabled', async () => {
    const spy = jest.spyOn(event, 'registerContainerReports');
    trigger.configuration.mode = 'batch';
    await trigger.init();
    expect(spy).toHaveBeenCalled();
});

const handleContainerReportTestCases = [
    {
        shouldTrigger: true,
        threshold: 'all',
        once: true,
        changed: true,
        updateAvailable: true,
        semverDiff: 'major',
    },
    {
        shouldTrigger: true,
        threshold: 'all',
        once: false,
        changed: false,
        updateAvailable: true,
        semverDiff: 'major',
    },
    {
        shouldTrigger: false,
        threshold: 'minor',
        once: true,
        changed: true,
        updateAvailable: true,
        semverDiff: 'major',
    },
    {
        shouldTrigger: false,
        threshold: 'minor',
        once: false,
        changed: false,
        updateAvailable: true,
        semverDiff: 'major',
    },
    {
        shouldTrigger: false,
        threshold: 'minor',
        once: false,
        changed: true,
        updateAvailable: false,
        semverDiff: 'major',
    },
    {
        shouldTrigger: false,
        threshold: 'all',
        once: false,
        changed: false,
        updateAvailable: true,
        semverDiff: 'major',
        error: { message: 'Registry error' },
    },
];

test.each(handleContainerReportTestCases)(
    'handleContainerReport should call trigger? ($shouldTrigger) when changed=$changed and updateAvailable=$updateAvailable and threshold=$threshold',
    async (item) => {
        trigger.configuration = {
            threshold: item.threshold,
            once: item.once,
            mode: 'simple',
        };
        await trigger.init();

        const spy = jest.spyOn(trigger, 'trigger');
        await trigger.handleContainerReport({
            changed: item.changed,
            container: {
                name: 'container1',
                updateAvailable: item.updateAvailable,
                updateKind: {
                    kind: 'tag',
                    semverDiff: item.semverDiff,
                },
                ...(item.error && { error: item.error }),
            },
        });
        if (item.shouldTrigger) {
            expect(spy).toHaveBeenCalledWith({
                name: 'container1',
                updateAvailable: item.updateAvailable,
                updateKind: {
                    kind: 'tag',
                    semverDiff: item.semverDiff,
                },
            });
        } else {
            expect(spy).not.toHaveBeenCalled();
        }
    },
);

test('handleContainerReport should warn when trigger method of the trigger fails', async () => {
    trigger.configuration = {
        threshold: 'all',
        mode: 'simple',
    };
    trigger.trigger = () => {
        throw new Error('Fail!!!');
    };
    await trigger.init();
    const spyLog = jest.spyOn(log, 'warn');
    await trigger.handleContainerReport({
        changed: true,
        container: {
            name: 'container1',
            updateAvailable: true,
        },
    });
    expect(spyLog).toHaveBeenCalledWith('Error (Fail!!!)');
});

const handleContainerReportsTestCases = [
    {
        shouldTrigger: true,
        threshold: 'all',
        once: true,
        changed: true,
        updateAvailable: true,
        semverDiff: 'major',
    },
    {
        shouldTrigger: true,
        threshold: 'all',
        once: false,
        changed: false,
        updateAvailable: true,
        semverDiff: 'major',
    },
    {
        shouldTrigger: false,
        threshold: 'minor',
        once: true,
        changed: true,
        updateAvailable: true,
        semverDiff: 'major',
    },
    {
        shouldTrigger: false,
        threshold: 'minor',
        once: false,
        changed: false,
        updateAvailable: true,
        semverDiff: 'major',
    },
    {
        shouldTrigger: false,
        threshold: 'minor',
        once: false,
        changed: true,
        updateAvailable: false,
        semverDiff: 'major',
    },
    {
        shouldTrigger: false,
        threshold: 'all',
        once: false,
        changed: false,
        updateAvailable: true,
        semverDiff: 'major',
        error: { message: 'Registry error' },
    },
];

test.each(handleContainerReportsTestCases)(
    'handleContainerReports should call triggerBatch? ($shouldTrigger) when changed=$changed and updateAvailable=$updateAvailable and threshold=$threshold',
    async (item) => {
        trigger.configuration = {
            threshold: item.threshold,
            once: item.once,
            mode: 'simple',
        };
        await trigger.init();

        const spy = jest.spyOn(trigger, 'triggerBatch');
        await trigger.handleContainerReports([
            {
                changed: item.changed,
                container: {
                    name: 'container1',
                    updateAvailable: item.updateAvailable,
                    updateKind: {
                        kind: 'tag',
                        semverDiff: item.semverDiff,
                    },
                    ...(item.error && { error: item.error }),
                },
            },
        ]);
        if (item.shouldTrigger) {
            expect(spy).toHaveBeenCalledWith([
                {
                    name: 'container1',
                    updateAvailable: item.updateAvailable,
                    updateKind: {
                        kind: 'tag',
                        semverDiff: item.semverDiff,
                    },
                },
            ]);
        } else {
            expect(spy).not.toHaveBeenCalled();
        }
    },
);

const isThresholdReachedTestCases = [
    {
        result: true,
        threshold: 'all',
        change: undefined,
        kind: 'tag',
    },
    {
        result: true,
        threshold: 'major',
        change: 'major',
        kind: 'tag',
    },
    {
        result: true,
        threshold: 'major',
        change: 'minor',
        kind: 'tag',
    },
    {
        result: true,
        threshold: 'major',
        change: 'patch',
        kind: 'tag',
    },
    {
        result: false,
        threshold: 'minor',
        change: 'major',
        kind: 'tag',
    },
    {
        result: true,
        threshold: 'minor',
        change: 'minor',
        kind: 'tag',
    },
    {
        result: true,
        threshold: 'minor',
        change: 'patch',
        kind: 'tag',
    },
    {
        result: false,
        threshold: 'patch',
        change: 'major',
        kind: 'tag',
    },
    {
        result: false,
        threshold: 'patch',
        change: 'minor',
        kind: 'tag',
    },
    {
        result: true,
        threshold: 'patch',
        change: 'patch',
        kind: 'tag',
    },
    {
        result: true,
        threshold: 'all',
        change: 'unknown',
        kind: 'digest',
    },
    {
        result: true,
        threshold: 'major',
        change: 'unknown',
        kind: 'digest',
    },
    {
        result: true,
        threshold: 'minor',
        change: 'unknown',
        kind: 'digest',
    },
    {
        result: true,
        threshold: 'patch',
        change: 'unknown',
        kind: 'digest',
    },
    {
        result: true,
        threshold: 'major',
        change: 'major',
        kind: 'digest',
    },
    {
        result: true,
        threshold: 'minor',
        change: 'minor',
        kind: 'digest',
    },
    {
        result: false,
        threshold: 'minor',
        change: 'major',
        kind: 'digest',
    },
    {
        result: true,
        threshold: 'patch',
        change: 'patch',
        kind: 'digest',
    },
    {
        result: true,
        threshold: 'patch',
        change: 'rebuild',
        kind: 'digest',
    },
    {
        result: true,
        threshold: 'minor',
        change: 'rebuild',
        kind: 'digest',
    },
    {
        result: true,
        threshold: 'major',
        change: 'rebuild',
        kind: 'digest',
    },
    {
        result: false,
        threshold: 'major-only',
        change: 'rebuild',
        kind: 'digest',
    },
    {
        result: false,
        threshold: 'minor-only',
        change: 'rebuild',
        kind: 'digest',
    },
    {
        result: false,
        threshold: 'patch-only',
        change: 'rebuild',
        kind: 'digest',
    },
];

test.each(isThresholdReachedTestCases)(
    'isThresholdReached should return $result when threshold is $threshold and change is $change',
    (item) => {
        trigger.configuration = {
            threshold: item.threshold,
        };
        expect(
            Trigger.isThresholdReached(
                {
                    updateKind: {
                        kind: item.kind,
                        semverDiff: item.change,
                    },
                },
                trigger.configuration.threshold,
            ),
        ).toEqual(item.result);
    },
);

test('isThresholdReached should return true when there is no semverDiff regardless of the threshold', async () => {
    trigger.configuration = {
        threshold: 'all',
    };
    expect(
        Trigger.isThresholdReached(
            {
                updateKind: { kind: 'digest' },
            },
            trigger.configuration.threshold,
        ),
    ).toBeTruthy();
});

const isExcludeThresholdReachedTestCases = [
    // threshold: all
    { threshold: 'all', kind: 'tag', change: 'major', expected: true },
    { threshold: 'all', kind: 'tag', change: 'minor', expected: true },
    { threshold: 'all', kind: 'tag', change: 'patch', expected: true },
    { threshold: 'all', kind: 'digest', change: 'unknown', expected: true },
    { threshold: 'all', kind: undefined, change: undefined, expected: true },

    // threshold: major
    { threshold: 'major', kind: 'tag', change: 'major', expected: true },
    { threshold: 'major', kind: 'tag', change: 'minor', expected: false },
    { threshold: 'major', kind: 'tag', change: 'patch', expected: false },
    { threshold: 'major', kind: 'digest', change: 'unknown', expected: false },
    { threshold: 'major', kind: undefined, change: undefined, expected: false },

    // threshold: major-only
    { threshold: 'major-only', kind: 'tag', change: 'major', expected: true },
    { threshold: 'major-only', kind: 'tag', change: 'minor', expected: false },
    { threshold: 'major-only', kind: 'tag', change: 'patch', expected: false },

    // threshold: minor
    { threshold: 'minor', kind: 'tag', change: 'major', expected: true },
    { threshold: 'minor', kind: 'tag', change: 'minor', expected: true },
    { threshold: 'minor', kind: 'tag', change: 'patch', expected: false },
    { threshold: 'minor', kind: 'digest', change: 'unknown', expected: false },

    // threshold: minor-only
    { threshold: 'minor-only', kind: 'tag', change: 'major', expected: false },
    { threshold: 'minor-only', kind: 'tag', change: 'minor', expected: true },
    { threshold: 'minor-only', kind: 'tag', change: 'patch', expected: false },

    // threshold: patch
    { threshold: 'patch', kind: 'tag', change: 'major', expected: true },
    { threshold: 'patch', kind: 'tag', change: 'minor', expected: true },
    { threshold: 'patch', kind: 'tag', change: 'patch', expected: true },
    { threshold: 'patch', kind: 'digest', change: 'unknown', expected: false },

    // threshold: patch-only
    { threshold: 'patch-only', kind: 'tag', change: 'major', expected: false },
    { threshold: 'patch-only', kind: 'tag', change: 'minor', expected: false },
    { threshold: 'patch-only', kind: 'tag', change: 'patch', expected: true },

    // digest updates with semverDiff
    { threshold: 'major', kind: 'digest', change: 'major', expected: true },
    { threshold: 'major', kind: 'digest', change: 'minor', expected: false },
    { threshold: 'minor', kind: 'digest', change: 'minor', expected: true },
    { threshold: 'minor', kind: 'digest', change: 'patch', expected: false },
    { threshold: 'patch', kind: 'digest', change: 'patch', expected: true },
    { threshold: 'patch', kind: 'digest', change: 'rebuild', expected: false },
    { threshold: 'all', kind: 'digest', change: 'rebuild', expected: true },
];

test.each(isExcludeThresholdReachedTestCases)(
    'isExcludeThresholdReached should return $expected when threshold=$threshold, kind=$kind, change=$change',
    ({ threshold, kind, change, expected }) => {
        const container = kind
            ? {
                  updateKind: {
                      kind,
                      semverDiff: change,
                  },
              }
            : {};
        expect(
            Trigger.isExcludeThresholdReached(
                container as Partial<Container>,
                threshold,
            ),
        ).toBe(expected);
    },
);

test('mustTrigger should include containers without trigger include label by default', async () => {
    trigger.type = 'smtp';
    trigger.name = 'gmail';
    delete trigger.configuration.includebydefault;

    expect(trigger.mustTrigger({})).toBeTruthy();
});

test('mustTrigger should ignore containers without trigger include label when include by default is disabled', async () => {
    trigger.type = 'dockercompose';
    trigger.name = 'local';
    trigger.configuration.includebydefault = false;

    expect(trigger.mustTrigger({})).toBeFalsy();
});

test('mustTrigger should include explicitly selected containers when include by default is disabled', async () => {
    trigger.type = 'dockercompose';
    trigger.name = 'local';
    trigger.configuration.includebydefault = false;

    expect(
        trigger.mustTrigger({
            triggerInclude: 'dockercompose.local',
        }),
    ).toBeTruthy();
});

test('mustTrigger should still honor trigger exclude when include by default is enabled', async () => {
    trigger.type = 'dockercompose';
    trigger.name = 'local';
    trigger.configuration.includebydefault = true;

    expect(
        trigger.mustTrigger({
            triggerExclude: 'dockercompose.local',
        }),
    ).toBeFalsy();
});

test('renderTemplate should replace placeholders when called', () => {
    expect(
        trigger.renderTemplate('Hello ${name} on ${watcher}', {
            name: 'my-app',
            watcher: 'local',
        }),
    ).toEqual('Hello my-app on local');
});

test('renderSimpleTitle should replace placeholders when called', async () => {
    expect(
        trigger.renderSimpleTitle({
            name: 'container-name',
            updateKind: {
                kind: 'tag',
            },
        }),
    ).toEqual('New tag found for container container-name');
});

test('renderSimpleBody should replace placeholders when called', async () => {
    expect(
        trigger.renderSimpleBody({
            name: 'container-name',
            updateKind: {
                kind: 'tag',
                localValue: '1.0.0',
                remoteValue: '2.0.0',
            },
            result: {
                link: 'http://test',
            },
        }),
    ).toEqual(
        'Container container-name running with tag 1.0.0 can be updated to tag 2.0.0\nhttp://test',
    );
});

describe('digest versions in the default notification body', () => {
    const updateKind = {
        kind: 'digest',
        localValue: 'sha256:old',
        remoteValue: 'sha256:new',
    };
    const body =
        'Container app running with digest sha256:old can be updated to digest sha256:new';
    const container = {
        name: 'app',
        updateKind,
        image: { version: '4.0.13.2932' },
        result: { version: '4.0.13.2933' },
    };

    beforeEach(() => {
        trigger.configuration = trigger.validateConfiguration({});
    });

    test.each([
        [
            '4.0.13.2932',
            '4.0.13.2933',
            'unknown',
            ' (4.0.13.2932 → 4.0.13.2933)',
        ],
        [
            '5.1.4_v2.0.11',
            '5.1.4_v2.0.12',
            'unknown',
            ' (5.1.4_v2.0.11 → 5.1.4_v2.0.12)',
        ],
        [
            '5.1.4_v2.0.11',
            '5.1.4_v2.0.11',
            'rebuild',
            ' (5.1.4_v2.0.11, rebuild)',
        ],
        ['1.2.3', '1.2.3', 'rebuild', ' (1.2.3, rebuild)'],
        ['v1.2.3', '1.2.3', 'rebuild', ' (v1.2.3 → 1.2.3, rebuild)'],
        ['1.2.3', '1.2.3', 'unknown', ' (1.2.3 → 1.2.3)'],
        ['1.2.3', undefined, undefined, ' (installed 1.2.3)'],
        [
            undefined,
            'v2.0.0-rc.1+build',
            undefined,
            ' (available v2.0.0-rc.1+build)',
        ],
        [undefined, undefined, undefined, ''],
        ['1.2.3\nsecret', '2.0.0', 'unknown', ' (available 2.0.0)'],
        ['1.2.3', '1.2.3-' + 'x'.repeat(65), 'rebuild', ' (installed 1.2.3)'],
        ['1.2.3${secret}', '<b>2.0.0</b>', 'unknown', ''],
    ])(
        'renders installed %s and available %s (%s)',
        (installed, available, semverDiff, suffix) => {
            expect(
                trigger.renderSimpleBody({
                    name: 'app',
                    updateKind: { ...updateKind, semverDiff },
                    image: { version: installed },
                    result: { version: available },
                }),
            ).toBe(body + suffix);
        },
    );

    test('keeps the link after the versions and leaves tag updates unchanged in a mixed batch', () => {
        const digest = {
            ...container,
            result: {
                ...container.result,
                link: 'https://example.org/changes',
            },
        };
        const tag = {
            ...container,
            updateKind: { kind: 'tag', localValue: '1.0', remoteValue: '2.0' },
        };
        expect(trigger.renderBatchBody([digest, tag])).toBe(
            `- ${body} (4.0.13.2932 → 4.0.13.2933)\nhttps://example.org/changes\n\n` +
                '- Container app running with tag 1.0 can be updated to tag 2.0\n',
        );
    });

    test('does not append versions to a custom template', () => {
        trigger.configuration.simplebody = '${local} -> ${remote}';
        expect(trigger.renderSimpleBody(container)).toBe(
            'sha256:old -> sha256:new',
        );
    });
});

test('renderSimpleBody should replace placeholders when template is a customized one', async () => {
    trigger.configuration.simplebody =
        'Watcher ${watcher} reports container ${name} available update';
    expect(
        trigger.renderSimpleBody({
            name: 'container-name',
            watcher: 'DUMMY',
        }),
    ).toEqual(
        'Watcher DUMMY reports container container-name available update',
    );
});

test('renderSimpleBody should evaluate js functions when template is a customized one', async () => {
    trigger.configuration.simplebody =
        'Container ${name} update from ${local.substring(0, 15)} to ${remote.substring(0, 15)}';
    expect(
        trigger.renderSimpleBody({
            name: 'container-name',
            updateKind: {
                kind: 'digest',
                localValue:
                    'sha256:9a82d5773ccfcb73ba341619fd44790a30750731568c25a6e070c2c44aa30bde',
                remoteValue:
                    'sha256:6cdd479147e4d2f1f853c7205ead7e2a0b0ccbad6e3ff0986e01936cbd179c17',
            },
        }),
    ).toEqual(
        'Container container-name update from sha256:9a82d577 to sha256:6cdd4791',
    );
});

test('renderBatchTitle should replace placeholders when called', async () => {
    expect(
        trigger.renderBatchTitle([
            {
                name: 'container-name',
                updateKind: {
                    kind: 'tag',
                },
            },
        ]),
    ).toEqual('1 updates available');
});

test('renderBatchTitle should expose count, hostname and watcher', async () => {
    trigger.configuration.batchtitle =
        '[${hostname}] ${count} updates on ${watcher}';
    const containers = [
        {
            name: 'c1',
            watcher: 'host1',
            updateKind: { kind: 'tag' },
        },
        {
            name: 'c2',
            watcher: 'host1',
            updateKind: { kind: 'tag' },
        },
    ];
    const prevEnv = process.env.WUD_LOG_HOSTNAME;
    try {
        process.env.WUD_LOG_HOSTNAME = 'custom-host';
        expect(trigger.renderBatchTitle(containers)).toEqual(
            '[custom-host] 2 updates on host1',
        );
    } finally {
        if (prevEnv === undefined) {
            delete process.env.WUD_LOG_HOSTNAME;
        } else {
            process.env.WUD_LOG_HOSTNAME = prevEnv;
        }
    }
});

test('renderBatchTitle should fall back to os.hostname when WUD_LOG_HOSTNAME is unset', async () => {
    trigger.configuration.batchtitle = '[${hostname}] ${count} updates';
    const prevEnv = process.env.WUD_LOG_HOSTNAME;
    try {
        delete process.env.WUD_LOG_HOSTNAME;
        const result = trigger.renderBatchTitle([
            { name: 'c1', updateKind: { kind: 'tag' } },
        ]);
        expect(result).toMatch(/^\[.+\] 1 updates$/);
    } finally {
        if (prevEnv !== undefined) {
            process.env.WUD_LOG_HOSTNAME = prevEnv;
        }
    }
});

test('renderBatchTitle should use first watcher when containers have multiple distinct watchers', async () => {
    trigger.configuration.batchtitle = '${count} updates (first: ${watcher})';
    const containers = [
        { name: 'c1', watcher: 'serverA', updateKind: { kind: 'tag' } },
        { name: 'c2', watcher: 'serverB', updateKind: { kind: 'tag' } },
    ];
    expect(trigger.renderBatchTitle(containers)).toEqual(
        '2 updates (first: serverA)',
    );
});

test('renderBatchTitle should handle empty containers and missing watcher gracefully', async () => {
    trigger.configuration.batchtitle =
        'count=${count}, watcher=${watcher || "none"}';
    expect(trigger.renderBatchTitle([])).toEqual('count=0, watcher=none');

    const containersWithoutWatcher = [
        { name: 'c1', updateKind: { kind: 'tag' } },
    ];
    expect(trigger.renderBatchTitle(containersWithoutWatcher)).toEqual(
        'count=1, watcher=none',
    );
});

test('renderTemplate should expose hostname and support container.link fallback', () => {
    const prevEnv = process.env.WUD_LOG_HOSTNAME;
    try {
        process.env.WUD_LOG_HOSTNAME = 'my-node';
        const res = trigger.renderTemplate('${hostname} - ${link}', {
            name: 'app',
            link: 'https://example.com/from-label',
        });
        expect(res).toEqual('my-node - https://example.com/from-label');
    } finally {
        if (prevEnv === undefined) {
            delete process.env.WUD_LOG_HOSTNAME;
        } else {
            process.env.WUD_LOG_HOSTNAME = prevEnv;
        }
    }
});

test('renderTemplate should fall back link to changelogUrl when link is absent (#1501)', () => {
    const res = trigger.renderTemplate('${link}', {
        name: 'app',
        changelogUrl: 'https://example.com/changelog',
    });
    expect(res).toEqual('https://example.com/changelog');
});

test('renderSimpleBody should include changelogUrl from container.result.link in default simplebody template (#1501)', async () => {
    const { validate: validateContainer } =
        await import('../../model/container');
    const validated = validateContainer({
        id: 'c-1',
        name: 'my-service',
        watcher: 'local',
        image: {
            id: 'img-1',
            name: 'custom/my-service',
            registry: { name: 'hub', url: 'https://hub' },
            tag: { value: '1.0.0', semver: true },
            digest: { watch: false },
            architecture: 'amd64',
            os: 'linux',
        },
        labels: {
            'wud.link.changelog':
                'https://github.com/my-org/my-service/releases/tag/v${tag}',
        },
        result: {
            tag: '2.0.0',
        },
    });

    const body = trigger.renderSimpleBody(validated);
    expect(body).toEqual(
        'Container my-service running with tag 1.0.0 can be updated to tag 2.0.0\nhttps://github.com/my-org/my-service/releases/tag/v2.0.0',
    );
});

test('renderTemplate should expose rich container metadata variables', () => {
    const container = {
        name: 'postgres',
        isOfficial: true,
        documentationUrl: 'https://hub.docker.com/_/postgres',
        changelogUrl: 'https://github.com/postgres/postgres/releases',
        upstreamUrl: 'https://github.com/postgres/postgres',
        result: {
            tag: '16.1',
        },
    };

    const templateWithContainerPrefix =
        '${container.name} | Official: ${container.isOfficial} | Doc: ${container.documentationUrl} | Changelog: ${container.changelogUrl} | Source: ${container.upstreamUrl}';
    expect(
        trigger.renderTemplate(templateWithContainerPrefix, container),
    ).toEqual(
        'postgres | Official: true | Doc: https://hub.docker.com/_/postgres | Changelog: https://github.com/postgres/postgres/releases | Source: https://github.com/postgres/postgres',
    );

    const templateWithShorthandVars =
        'Official: ${isOfficial} | Doc: ${documentationUrl} | Changelog: ${changelogUrl} | Source: ${upstreamUrl}';
    expect(
        trigger.renderTemplate(templateWithShorthandVars, container),
    ).toEqual(
        'Official: true | Doc: https://hub.docker.com/_/postgres | Changelog: https://github.com/postgres/postgres/releases | Source: https://github.com/postgres/postgres',
    );
});

test('renderBatchBody should replace placeholders when called', async () => {
    expect(
        trigger.renderBatchBody([
            {
                name: 'container-name',
                updateKind: {
                    kind: 'tag',
                    localValue: '1.0.0',
                    remoteValue: '2.0.0',
                },
                result: {
                    link: 'http://test',
                },
            },
        ]),
    ).toEqual(
        '- Container container-name running with tag 1.0.0 can be updated to tag 2.0.0\nhttp://test\n',
    );
});

test('validateConfiguration should accept ondigest option', async () => {
    const validatedConfiguration = trigger.validateConfiguration({});
    expect(validatedConfiguration.ondigest).toBeUndefined();

    const validatedWithFalse = trigger.validateConfiguration({
        ondigest: false,
    });
    expect(validatedWithFalse.ondigest).toBe(false);

    const validatedWithTrue = trigger.validateConfiguration({
        ondigest: true,
    });
    expect(validatedWithTrue.ondigest).toBe(true);
});

test('mustTrigger should return false for digest update when ondigest is false', async () => {
    trigger.configuration.ondigest = false;
    expect(
        trigger.mustTrigger({
            name: 'container1',
            updateKind: {
                kind: 'digest',
                localValue: 'sha256:111',
                remoteValue: 'sha256:222',
            },
        }),
    ).toBe(false);
});

test('mustTrigger should return true for tag update when ondigest is false', async () => {
    trigger.configuration.ondigest = false;
    expect(
        trigger.mustTrigger({
            name: 'container1',
            updateKind: {
                kind: 'tag',
                localValue: '1.0.0',
                remoteValue: '2.0.0',
            },
        }),
    ).toBe(true);
});

test('mustTrigger should return true for digest update when ondigest is true', async () => {
    trigger.configuration.ondigest = true;
    expect(
        trigger.mustTrigger({
            name: 'container1',
            updateKind: {
                kind: 'digest',
                localValue: 'sha256:111',
                remoteValue: 'sha256:222',
            },
        }),
    ).toBe(true);
});

test('mustTrigger should allow overriding ondigest via specific container label', async () => {
    trigger.type = 'mock';
    trigger.name = 'trigger1';
    trigger.configuration.ondigest = false;

    expect(
        trigger.mustTrigger({
            name: 'container1',
            updateKind: {
                kind: 'digest',
            },
            labels: {
                'wud.trigger.mock.trigger1.ondigest': 'true',
            },
        }),
    ).toBe(true);

    trigger.configuration.ondigest = true;
    expect(
        trigger.mustTrigger({
            name: 'container1',
            updateKind: {
                kind: 'digest',
            },
            labels: {
                'wud.trigger.mock.trigger1.ondigest': 'false',
            },
        }),
    ).toBe(false);
});

test('mustTrigger should allow overriding ondigest via type container label', async () => {
    trigger.type = 'mock';
    trigger.name = 'trigger1';
    trigger.configuration.ondigest = false;

    expect(
        trigger.mustTrigger({
            name: 'container1',
            updateKind: {
                kind: 'digest',
            },
            labels: {
                'wud.trigger.mock.ondigest': 'true',
            },
        }),
    ).toBe(true);
});

test('mustTrigger should allow overriding ondigest via generic container label', async () => {
    trigger.type = 'mock';
    trigger.name = 'trigger1';
    trigger.configuration.ondigest = false;

    expect(
        trigger.mustTrigger({
            name: 'container1',
            updateKind: {
                kind: 'digest',
            },
            labels: {
                'wud.trigger.ondigest': 'true',
            },
        }),
    ).toBe(true);
});

test('handleContainerReport should ignore digest update and log debug when ondigest is false', async () => {
    trigger.configuration.ondigest = false;
    const triggerSpy = jest.spyOn(trigger, 'trigger');
    const debugSpy = jest.fn();
    trigger.log = {
        ...log,
        child: () => ({
            debug: debugSpy,
            warn: jest.fn(),
        }),
    };

    await trigger.handleContainerReport({
        changed: true,
        container: {
            name: 'container1',
            updateAvailable: true,
            updateKind: {
                kind: 'digest',
            },
        },
    });

    expect(triggerSpy).not.toHaveBeenCalled();
    expect(debugSpy).toHaveBeenCalledWith(
        'Digest update ignored because ondigest is disabled',
    );
});

test('handleContainerReports should filter out digest updates when ondigest is false in batch mode', async () => {
    trigger.configuration.ondigest = false;
    const triggerBatchSpy = jest.spyOn(trigger, 'triggerBatch');

    const digestContainer = {
        name: 'container-digest',
        updateAvailable: true,
        updateKind: {
            kind: 'digest',
        },
    };
    const tagContainer = {
        name: 'container-tag',
        updateAvailable: true,
        updateKind: {
            kind: 'tag',
        },
    };

    await trigger.handleContainerReports([
        {
            changed: true,
            container: digestContainer,
        },
        {
            changed: true,
            container: tagContainer,
        },
    ]);

    expect(triggerBatchSpy).toHaveBeenCalledWith([tagContainer]);
});

describe('rollback notifications', () => {
    test('triggerRollback should be a no-op by default', async () => {
        const report = {
            scope: 'container',
            container: { name: 'test' },
            status: 'succeeded',
        };
        await expect(trigger.triggerRollback(report)).resolves.toBeUndefined();
    });

    test('supportsRollbackNotifications should be false by default', () => {
        expect(trigger.supportsRollbackNotifications()).toBe(false);
    });

    test('supportsRollbackNotifications should be false for mutating triggers', () => {
        const mutating = new Trigger();
        mutating.type = 'docker';
        expect(mutating.supportsRollbackNotifications()).toBe(false);
    });

    test('renderRollbackTitle/Body should fall back to the historic strings', () => {
        trigger.configuration = {};
        const report = {
            scope: 'container',
            container: { name: 'web' },
            oldImageRef: 'test/web:1.0.0',
            newImageRef: 'test/web:2.0.0',
            reason: 'unhealthy',
            status: 'succeeded',
        };
        expect(trigger.renderRollbackTitle(report)).toBe(
            'Rollback of web (unhealthy)',
        );
        expect(trigger.renderRollbackBody(report)).toBe(
            'Container web was rolled back from test/web:2.0.0 to test/web:1.0.0 (reason: unhealthy).',
        );
    });

    test('rollback templates should render byte-identical default output', () => {
        const validated = trigger.validateConfiguration({});
        trigger.configuration = validated;
        const success = {
            scope: 'container',
            container: { name: 'web' },
            oldImageRef: 'test/web:1.0.0',
            newImageRef: 'test/web:2.0.0',
            reason: 'unhealthy',
            status: 'succeeded',
        };
        expect(trigger.renderRollbackTitle(success)).toBe(
            'Rollback of web (unhealthy)',
        );
        expect(trigger.renderRollbackBody(success)).toBe(
            'Container web was rolled back from test/web:2.0.0 to test/web:1.0.0 (reason: unhealthy).',
        );

        const failed = {
            scope: 'container',
            container: { name: 'web' },
            status: 'failed',
            error: { step: 'S3', message: 'rename failed' },
            archiveName: 'web-wud-old-123',
        };
        expect(trigger.renderRollbackTitle(failed)).toBe(
            'Rollback FAILED for web',
        );
        expect(trigger.renderRollbackBody(failed)).toBe(
            'Rollback of web failed at step S3: rename failed\nThe previous container is kept as web-wud-old-123 for manual recovery.',
        );
    });

    test('rollback templates should be overridable via configuration', () => {
        trigger.configuration = {
            rollbacktitle: 'RB ${status} ${name}',
            rollbackbody:
                'old=${oldImageRef} new=${newImageRef} reason=${reason}',
        };
        const report = {
            scope: 'container',
            container: { name: 'web' },
            oldImageRef: 'test/web:1.0.0',
            newImageRef: 'test/web:2.0.0',
            reason: 'unhealthy',
            status: 'succeeded',
        };
        expect(trigger.renderRollbackTitle(report)).toBe('RB succeeded web');
        expect(trigger.renderRollbackBody(report)).toBe(
            'old=test/web:1.0.0 new=test/web:2.0.0 reason=unhealthy',
        );
    });

    test('handleContainerRollback should forward the report to triggerRollback', async () => {
        trigger.type = 'slack';
        const spy = jest
            .spyOn(trigger, 'triggerRollback')
            .mockResolvedValue(undefined);
        const report = {
            scope: 'container',
            container: { name: 'test' },
            status: 'succeeded',
        };
        await trigger.handleContainerRollback(report);
        expect(spy).toHaveBeenCalledWith(report);
    });

    test('handleContainerRollback should swallow notification errors', async () => {
        trigger.type = 'slack';
        jest.spyOn(trigger, 'triggerRollback').mockRejectedValue(
            new Error('boom'),
        );
        await expect(
            trigger.handleContainerRollback({
                scope: 'container',
                status: 'succeeded',
            }),
        ).resolves.toBeUndefined();
    });

    test('renderRollbackTitle/Body should describe a successful rollback', () => {
        const report = {
            scope: 'container',
            container: { name: 'web' },
            oldImageRef: 'test/web:1.0.0',
            newImageRef: 'test/web:2.0.0',
            reason: 'unhealthy',
            status: 'succeeded',
        };
        expect(trigger.renderRollbackTitle(report)).toContain('web');
        expect(trigger.renderRollbackBody(report)).toContain('test/web:1.0.0');
        expect(trigger.renderRollbackBody(report)).toContain('unhealthy');
    });

    test('renderRollbackTitle/Body should describe a failed rollback', () => {
        const report = {
            scope: 'container',
            container: { name: 'web' },
            status: 'failed',
            error: { step: 'S3', message: 'rename failed' },
            archiveName: 'web-wud-old-123',
        };
        expect(trigger.renderRollbackTitle(report)).toContain('FAILED');
        expect(trigger.renderRollbackBody(report)).toContain('S3');
        expect(trigger.renderRollbackBody(report)).toContain('web-wud-old-123');
    });
});

describe('granular per-trigger labels (fixes #691)', () => {
    test('Case 1: targeted activation of auto-update trigger with includebydefault=false while default notification triggers still fire', () => {
        // Trigger 1: docker.autoupdate (includebydefault: false)
        const autoUpdateTrigger = new Trigger();
        autoUpdateTrigger.type = 'docker';
        autoUpdateTrigger.name = 'autoupdate';
        autoUpdateTrigger.configuration = { includebydefault: false };

        // Trigger 2: telegram.notify (includebydefault: true)
        const notifyTrigger = new Trigger();
        notifyTrigger.type = 'telegram';
        notifyTrigger.name = 'notify';
        notifyTrigger.configuration = { includebydefault: true };

        const container = {
            name: 'my-app',
            labels: {
                'wud.trigger.docker.autoupdate.enabled': 'true',
            },
        };

        expect(autoUpdateTrigger.isTriggerEnabled(container)).toBe(true);
        expect(autoUpdateTrigger.mustTrigger(container)).toBe(true);

        expect(notifyTrigger.isTriggerEnabled(container)).toBe(true);
        expect(notifyTrigger.mustTrigger(container)).toBe(true);
    });

    test('Case 2: targeted deactivation of default trigger (wud.trigger.telegram.notify.enabled=false)', () => {
        const notifyTrigger = new Trigger();
        notifyTrigger.type = 'telegram';
        notifyTrigger.name = 'notify';
        notifyTrigger.configuration = { includebydefault: true };

        const otherTrigger = new Trigger();
        otherTrigger.type = 'smtp';
        otherTrigger.name = 'mail';
        otherTrigger.configuration = { includebydefault: true };

        const container = {
            name: 'my-app',
            labels: {
                'wud.trigger.telegram.notify.enabled': 'false',
            },
        };

        expect(notifyTrigger.isTriggerEnabled(container)).toBe(false);
        expect(notifyTrigger.mustTrigger(container)).toBe(false);

        expect(otherTrigger.isTriggerEnabled(container)).toBe(true);
        expect(otherTrigger.mustTrigger(container)).toBe(true);
    });

    describe('Case 3: precedence instance (<type>.<name>) > type (<type>) > global include/exclude > includebydefault', () => {
        test('instance=true overrides type=false', () => {
            const tr = new Trigger();
            tr.type = 'docker';
            tr.name = 'autoupdate';
            tr.configuration = { includebydefault: false };

            const container = {
                labels: {
                    'wud.trigger.docker.enabled': 'false',
                    'wud.trigger.docker.autoupdate.enabled': 'true',
                },
            };

            expect(tr.isTriggerEnabled(container)).toBe(true);
        });

        test('instance=false overrides type=true', () => {
            const tr = new Trigger();
            tr.type = 'docker';
            tr.name = 'autoupdate';
            tr.configuration = { includebydefault: false };

            const container = {
                labels: {
                    'wud.trigger.docker.enabled': 'true',
                    'wud.trigger.docker.autoupdate.enabled': 'false',
                },
            };

            expect(tr.isTriggerEnabled(container)).toBe(false);
        });

        test('instance=true overrides global triggerExclude', () => {
            const tr = new Trigger();
            tr.type = 'docker';
            tr.name = 'autoupdate';
            tr.configuration = { includebydefault: true };

            const container = {
                triggerExclude: 'docker.autoupdate',
                labels: {
                    'wud.trigger.docker.autoupdate.enabled': 'true',
                },
            };

            expect(tr.isTriggerEnabled(container)).toBe(true);
        });

        test('instance=false overrides global triggerInclude', () => {
            const tr = new Trigger();
            tr.type = 'docker';
            tr.name = 'autoupdate';
            tr.configuration = { includebydefault: false };

            const container = {
                triggerInclude: 'docker.autoupdate',
                labels: {
                    'wud.trigger.docker.autoupdate.enabled': 'false',
                },
            };

            expect(tr.isTriggerEnabled(container)).toBe(false);
        });

        test('type=true overrides global triggerExclude', () => {
            const tr = new Trigger();
            tr.type = 'docker';
            tr.name = 'autoupdate';
            tr.configuration = { includebydefault: true };

            const container = {
                triggerExclude: 'docker.autoupdate',
                labels: {
                    'wud.trigger.docker.enabled': 'true',
                },
            };

            expect(tr.isTriggerEnabled(container)).toBe(true);
        });

        test('type=false overrides global triggerInclude', () => {
            const tr = new Trigger();
            tr.type = 'docker';
            tr.name = 'autoupdate';
            tr.configuration = { includebydefault: false };

            const container = {
                triggerInclude: 'docker.autoupdate',
                labels: {
                    'wud.trigger.docker.enabled': 'false',
                },
            };

            expect(tr.isTriggerEnabled(container)).toBe(false);
        });

        test('global triggerInclude / triggerExclude overrides includebydefault', () => {
            const trInclude = new Trigger();
            trInclude.type = 'docker';
            trInclude.name = 'autoupdate';
            trInclude.configuration = { includebydefault: false };

            const trExclude = new Trigger();
            trExclude.type = 'telegram';
            trExclude.name = 'notify';
            trExclude.configuration = { includebydefault: true };

            const container = {
                triggerInclude: 'docker.autoupdate',
                triggerExclude: 'telegram.notify',
            };

            expect(trInclude.isTriggerEnabled(container)).toBe(true);
            expect(trExclude.isTriggerEnabled(container)).toBe(false);
        });

        test('falls back to includebydefault when no labels or include/exclude match', () => {
            const trDefaultTrue = new Trigger();
            trDefaultTrue.type = 'telegram';
            trDefaultTrue.name = 'notify';
            trDefaultTrue.configuration = { includebydefault: true };

            const trDefaultFalse = new Trigger();
            trDefaultFalse.type = 'docker';
            trDefaultFalse.name = 'autoupdate';
            trDefaultFalse.configuration = { includebydefault: false };

            const container = {};

            expect(trDefaultTrue.isTriggerEnabled(container)).toBe(true);
            expect(trDefaultFalse.isTriggerEnabled(container)).toBe(false);
        });
    });

    describe('Case 4: strict backward compatibility with wud.trigger.include / exclude allowlist', () => {
        test('triggerInclude exclusively includes specified trigger and excludes others', () => {
            const trIncluded = new Trigger();
            trIncluded.type = 'dockercompose';
            trIncluded.name = 'local';
            trIncluded.configuration = { includebydefault: false };

            const trOther = new Trigger();
            trOther.type = 'telegram';
            trOther.name = 'notify';
            trOther.configuration = { includebydefault: true };

            const container = {
                triggerInclude: 'dockercompose.local',
            };

            expect(trIncluded.isTriggerEnabled(container)).toBe(true);
            expect(trOther.isTriggerEnabled(container)).toBe(false);
        });

        test('triggerExclude excludes specified trigger while others remain enabled', () => {
            const trExcluded = new Trigger();
            trExcluded.type = 'dockercompose';
            trExcluded.name = 'local';
            trExcluded.configuration = { includebydefault: true };

            const trOther = new Trigger();
            trOther.type = 'telegram';
            trOther.name = 'notify';
            trOther.configuration = { includebydefault: true };

            const container = {
                triggerExclude: 'dockercompose.local',
            };

            expect(trExcluded.isTriggerEnabled(container)).toBe(false);
            expect(trOther.isTriggerEnabled(container)).toBe(true);
        });

        test('honors threshold on triggerInclude', () => {
            const tr = new Trigger();
            tr.type = 'dockercompose';
            tr.name = 'local';
            tr.configuration = { includebydefault: false };

            const containerPatch = {
                triggerInclude: 'dockercompose.local:patch',
                updateKind: { kind: 'tag', semverDiff: 'minor' },
            };
            const containerMatch = {
                triggerInclude: 'dockercompose.local:minor',
                updateKind: { kind: 'tag', semverDiff: 'minor' },
            };

            expect(tr.isTriggerEnabled(containerPatch)).toBe(false);
            expect(tr.isTriggerEnabled(containerMatch)).toBe(true);
        });

        test('honors threshold on triggerExclude (fixes #652)', () => {
            const tr = new Trigger();
            tr.type = 'dockercompose';
            tr.name = 'local';
            tr.configuration = { includebydefault: true };

            // exclude=major should NOT exclude patch or minor updates, but should exclude major updates
            const containerExcludeMajorPatch = {
                triggerExclude: 'dockercompose.local:major',
                updateKind: { kind: 'tag', semverDiff: 'patch' },
            };
            const containerExcludeMajorMinor = {
                triggerExclude: 'dockercompose.local:major',
                updateKind: { kind: 'tag', semverDiff: 'minor' },
            };
            const containerExcludeMajor = {
                triggerExclude: 'dockercompose.local:major',
                updateKind: { kind: 'tag', semverDiff: 'major' },
            };
            expect(tr.isTriggerEnabled(containerExcludeMajorPatch)).toBe(true);
            expect(tr.isTriggerEnabled(containerExcludeMajorMinor)).toBe(true);
            expect(tr.isTriggerEnabled(containerExcludeMajor)).toBe(false);

            // exclude=minor should NOT exclude patch updates, but should exclude minor and major updates
            const containerExcludeMinorPatch = {
                triggerExclude: 'dockercompose.local:minor',
                updateKind: { kind: 'tag', semverDiff: 'patch' },
            };
            const containerExcludeMinor = {
                triggerExclude: 'dockercompose.local:minor',
                updateKind: { kind: 'tag', semverDiff: 'minor' },
            };
            const containerExcludeMinorMajor = {
                triggerExclude: 'dockercompose.local:minor',
                updateKind: { kind: 'tag', semverDiff: 'major' },
            };
            expect(tr.isTriggerEnabled(containerExcludeMinorPatch)).toBe(true);
            expect(tr.isTriggerEnabled(containerExcludeMinor)).toBe(false);
            expect(tr.isTriggerEnabled(containerExcludeMinorMajor)).toBe(false);

            // exclude=patch should exclude patch, minor, and major updates
            const containerExcludePatch = {
                triggerExclude: 'dockercompose.local:patch',
                updateKind: { kind: 'tag', semverDiff: 'patch' },
            };
            expect(tr.isTriggerEnabled(containerExcludePatch)).toBe(false);

            // exclude=major-only should only exclude major updates
            const containerExcludeMajorOnlyMinor = {
                triggerExclude: 'dockercompose.local:major-only',
                updateKind: { kind: 'tag', semverDiff: 'minor' },
            };
            const containerExcludeMajorOnlyMajor = {
                triggerExclude: 'dockercompose.local:major-only',
                updateKind: { kind: 'tag', semverDiff: 'major' },
            };
            expect(tr.isTriggerEnabled(containerExcludeMajorOnlyMinor)).toBe(
                true,
            );
            expect(tr.isTriggerEnabled(containerExcludeMajorOnlyMajor)).toBe(
                false,
            );

            // exclude=minor-only should only exclude minor updates
            const containerExcludeMinorOnlyMajor = {
                triggerExclude: 'dockercompose.local:minor-only',
                updateKind: { kind: 'tag', semverDiff: 'major' },
            };
            const containerExcludeMinorOnlyMinor = {
                triggerExclude: 'dockercompose.local:minor-only',
                updateKind: { kind: 'tag', semverDiff: 'minor' },
            };
            expect(tr.isTriggerEnabled(containerExcludeMinorOnlyMajor)).toBe(
                true,
            );
            expect(tr.isTriggerEnabled(containerExcludeMinorOnlyMinor)).toBe(
                false,
            );

            // semver exclusion rules do not exclude digest updates
            const containerExcludeDigest = {
                triggerExclude: 'dockercompose.local:major',
                updateKind: { kind: 'digest' },
            };
            expect(tr.isTriggerEnabled(containerExcludeDigest)).toBe(true);

            // exclude=all excludes all updates including digest
            const containerExcludeAllDigest = {
                triggerExclude: 'dockercompose.local:all',
                updateKind: { kind: 'digest' },
            };
            expect(tr.isTriggerEnabled(containerExcludeAllDigest)).toBe(false);
        });
    });

    describe('label prefix support (canonical getwud.app/, wud., unprefixed)', () => {
        test('supports getwud.app/ prefix', () => {
            const tr = new Trigger();
            tr.type = 'docker';
            tr.name = 'autoupdate';
            tr.configuration = { includebydefault: false };

            const container = {
                labels: {
                    'getwud.app/trigger.docker.autoupdate.enabled': 'true',
                },
            };

            expect(tr.isTriggerEnabled(container)).toBe(true);
        });

        test('supports boolean values (true / false)', () => {
            const tr = new Trigger();
            tr.type = 'docker';
            tr.name = 'autoupdate';
            tr.configuration = { includebydefault: false };

            expect(
                tr.isTriggerEnabled({
                    labels: { 'wud.trigger.docker.autoupdate.enabled': true },
                }),
            ).toBe(true);
            expect(
                tr.isTriggerEnabled({
                    labels: { 'wud.trigger.docker.autoupdate.enabled': false },
                }),
            ).toBe(false);
        });

        test('supports case-insensitive string values', () => {
            const tr = new Trigger();
            tr.type = 'docker';
            tr.name = 'autoupdate';
            tr.configuration = { includebydefault: false };

            expect(
                tr.isTriggerEnabled({
                    labels: { 'wud.trigger.docker.autoupdate.enabled': 'TRUE' },
                }),
            ).toBe(true);
            expect(
                tr.isTriggerEnabled({
                    labels: {
                        'wud.trigger.docker.autoupdate.enabled': 'False',
                    },
                }),
            ).toBe(false);
        });
    });

    describe('static helpers: findLabelValue and parseBooleanLabel', () => {
        test('findLabelValue returns undefined when labels undefined', () => {
            expect(Trigger.findLabelValue(undefined, 'test')).toBeUndefined();
        });

        test('findLabelValue finds wud., getwud.app/, or unprefixed label', () => {
            expect(Trigger.findLabelValue({ 'wud.test': 'val1' }, 'test')).toBe(
                'val1',
            );
            expect(
                Trigger.findLabelValue({ 'getwud.app/test': 'val2' }, 'test'),
            ).toBe('val2');
            expect(Trigger.findLabelValue({ test: 'val3' }, 'test')).toBe(
                'val3',
            );
        });

        test('parseBooleanLabel parses boolean, string, and returns undefined for invalid', () => {
            expect(Trigger.parseBooleanLabel(true)).toBe(true);
            expect(Trigger.parseBooleanLabel(false)).toBe(false);
            expect(Trigger.parseBooleanLabel('true')).toBe(true);
            expect(Trigger.parseBooleanLabel('FALSE')).toBe(false);
            expect(Trigger.parseBooleanLabel(undefined)).toBeUndefined();
            expect(Trigger.parseBooleanLabel(null)).toBeUndefined();
            expect(Trigger.parseBooleanLabel('invalid')).toBeUndefined();
        });
    });

    describe('handleCheckFailures', () => {
        const report = (name, overrides = {}) => ({
            changed: false,
            errorChanged: true,
            container: {
                id: name,
                name,
                labels: {},
                error: { message: 'HTTP 401 Unauthorized' },
            },
            ...overrides,
        });

        beforeEach(() => {
            trigger.type = 'mock';
            trigger.name = 'test';
            trigger.configuration = {
                ...trigger.validateConfiguration({ events: 'checkfailure' }),
            };
            trigger.trigger = jest.fn();
            trigger.triggerBatch = jest.fn();
        });

        test('should notify each container which starts to fail in simple mode', async () => {
            await trigger.handleCheckFailures([
                report('web'),
                report('db', { errorChanged: false }),
            ]);
            expect(trigger.trigger).toHaveBeenCalledTimes(1);
            const container = trigger.trigger.mock.calls[0][0];
            expect(trigger.renderSimpleTitle(container)).toBe(
                'Update check FAILED for web',
            );
            expect(trigger.renderSimpleBody(container)).toBe(
                'Container web could not be checked for updates: HTTP 401 Unauthorized',
            );
        });

        test('should send a single notification in batch mode', async () => {
            trigger.configuration.mode = 'batch';
            await trigger.handleCheckFailures([report('web'), report('db')]);
            expect(trigger.trigger).not.toHaveBeenCalled();
            expect(trigger.triggerBatch).toHaveBeenCalledTimes(1);
            const containers = trigger.triggerBatch.mock.calls[0][0];
            expect(trigger.renderBatchTitle(containers)).toBe(
                '2 update checks failed',
            );
            expect(trigger.renderBatchBody(containers)).toContain(
                '- Container db could not be checked for updates: HTTP 401 Unauthorized',
            );
        });

        test.each(['simple', 'batch'])(
            'should notify at each failed check in %s mode when once is disabled',
            async (mode) => {
                trigger.configuration.mode = mode;
                trigger.configuration.once = false;
                await trigger.handleCheckFailures([
                    report('web', { errorChanged: false }),
                    {
                        changed: false,
                        errorChanged: false,
                        container: { id: 'db', name: 'db', labels: {} },
                    },
                ]);
                const notified =
                    mode === 'batch'
                        ? trigger.triggerBatch.mock.calls[0][0]
                        : trigger.trigger.mock.calls.map(([c]) => c);
                expect(notified.map(({ name }) => name)).toEqual(['web']);
            },
        );

        test('should not notify by default', async () => {
            trigger.configuration = trigger.validateConfiguration({});
            await trigger.handleCheckFailures([report('web')]);
            expect(trigger.trigger).not.toHaveBeenCalled();
        });

        test('should honor container labels', async () => {
            const excluded = report('web');
            excluded.container.labels = { 'wud.trigger.events': 'available' };
            const disabled = report('db');
            disabled.container.labels = { 'wud.trigger.mock.enabled': 'false' };
            await trigger.handleCheckFailures([excluded, disabled]);
            expect(trigger.trigger).not.toHaveBeenCalled();
        });

        test('should never run triggers which update containers', async () => {
            trigger.type = 'docker';
            await trigger.handleCheckFailures([report('web')]);
            expect(trigger.trigger).not.toHaveBeenCalled();
        });

        test('should not throw when the notification fails', async () => {
            trigger.trigger.mockRejectedValue(new Error('boom'));
            await expect(
                trigger.handleCheckFailures([report('web')]),
            ).resolves.toBeUndefined();
            expect(log.warn).toHaveBeenCalledWith('Error (boom)');
        });

        test.each([
            ['simple', 'registerContainerReport', (r) => r],
            ['batch', 'registerContainerReports', (r) => [r]],
        ])(
            'should be registered on init in %s mode',
            async (mode, register, payload) => {
                trigger.configuration.mode = mode;
                const spy = jest.spyOn(event, register);
                await trigger.init();
                expect(spy).toHaveBeenCalledTimes(1);
                await spy.mock.calls[0][0](payload(report('web')));
                expect(
                    mode === 'batch' ? trigger.triggerBatch : trigger.trigger,
                ).toHaveBeenCalledTimes(1);
            },
        );
    });

    describe('handleContainerUpdateSuccess and handleContainerUpdateFailure', () => {
        let testTrigger: any;

        beforeEach(() => {
            testTrigger = new Trigger();
            testTrigger.type = 'smtp';
            testTrigger.name = 'email';
            testTrigger.configuration = testTrigger.validateConfiguration({
                events: ['success', 'failure'],
            });
            testTrigger.trigger = jest.fn().mockResolvedValue(undefined);
            testTrigger.triggerBatch = jest.fn().mockResolvedValue(undefined);
        });

        test('handleContainerUpdateSuccess should call trigger with updateEvent=success', async () => {
            const container: any = {
                name: 'web',
                updateAvailable: true,
            };
            await testTrigger.handleContainerUpdateSuccess(container);
            expect(testTrigger.trigger).toHaveBeenCalledWith(
                expect.objectContaining({
                    name: 'web',
                    updateEvent: 'success',
                }),
            );
        });

        test('handleContainerUpdateSuccess should call triggerBatch when mode is batch', async () => {
            testTrigger.configuration.mode = 'batch';
            const container: any = {
                name: 'web',
                updateAvailable: true,
            };
            await testTrigger.handleContainerUpdateSuccess(container);
            expect(testTrigger.triggerBatch).toHaveBeenCalledWith([
                expect.objectContaining({
                    name: 'web',
                    updateEvent: 'success',
                }),
            ]);
        });

        test('handleContainerUpdateSuccess should not fire when not subscribed to success event', async () => {
            testTrigger.configuration.events = ['available'];
            const container: any = {
                name: 'web',
                updateAvailable: true,
            };
            await testTrigger.handleContainerUpdateSuccess(container);
            expect(testTrigger.trigger).not.toHaveBeenCalled();
        });

        test('handleContainerUpdateSuccess should not fire for mutating triggers', async () => {
            testTrigger.type = 'docker';
            const container: any = {
                name: 'web',
                updateAvailable: true,
            };
            await testTrigger.handleContainerUpdateSuccess(container);
            expect(testTrigger.trigger).not.toHaveBeenCalled();
        });

        test('handleContainerUpdateFailure should call trigger with updateEvent=failure', async () => {
            const container: any = {
                name: 'web',
                error: { message: 'container crash' },
            };
            await testTrigger.handleContainerUpdateFailure(container);
            expect(testTrigger.trigger).toHaveBeenCalledWith(
                expect.objectContaining({
                    name: 'web',
                    updateEvent: 'failure',
                }),
            );
        });

        test('handleContainerUpdateFailure should not fire when not subscribed to failure event', async () => {
            testTrigger.configuration.events = ['available'];
            const container: any = {
                name: 'web',
            };
            await testTrigger.handleContainerUpdateFailure(container);
            expect(testTrigger.trigger).not.toHaveBeenCalled();
        });

        test('renderSimpleTitle and renderSimpleBody should format success and failure messages', () => {
            const successContainer: any = {
                name: 'my-app',
                updateEvent: 'success',
            };
            expect(testTrigger.renderSimpleTitle(successContainer)).toEqual(
                'Update SUCCESS for my-app',
            );
            expect(testTrigger.renderSimpleBody(successContainer)).toEqual(
                'Container my-app has been successfully updated.',
            );

            const failureContainer: any = {
                name: 'my-app',
                updateEvent: 'failure',
                error: { message: 'pull timeout' },
            };
            expect(testTrigger.renderSimpleTitle(failureContainer)).toEqual(
                'Update FAILED for my-app',
            );
            expect(testTrigger.renderSimpleBody(failureContainer)).toEqual(
                'Container my-app update failed: pull timeout',
            );
        });

        test('renderBatchTitle should format success and failure events', () => {
            const successContainer: any = {
                name: 'my-app',
                updateEvent: 'success',
            };
            expect(testTrigger.renderBatchTitle([successContainer])).toEqual(
                'Update SUCCESS for my-app',
            );

            const failureContainer: any = {
                name: 'my-app',
                updateEvent: 'failure',
            };
            expect(testTrigger.renderBatchTitle([failureContainer])).toEqual(
                'Update FAILED for my-app',
            );
        });
    });

    describe('preload mode', () => {
        let preloadTrigger;

        class PreloadCapableTrigger extends Trigger {
            supportsPreload() {
                return true;
            }
            async preload(container) {
                // mock implementation
            }
        }

        beforeEach(() => {
            preloadTrigger = new PreloadCapableTrigger();
            preloadTrigger.type = 'docker';
            preloadTrigger.name = 'test';
            preloadTrigger.log = log;
            preloadTrigger.configuration = {
                auto: false,
                preload: true,
                threshold: 'all',
                includebydefault: true,
                ondigest: true,
            };
        });

        test('base Trigger should have supportsPreload=false by default', () => {
            const baseTrigger = new Trigger();
            expect(baseTrigger.supportsPreload()).toBe(false);
        });

        test('base Trigger preload() should be a no-op resolving void', async () => {
            const baseTrigger = new Trigger();
            await expect(baseTrigger.preload({})).resolves.toBeUndefined();
        });

        test('init should register to container report when auto=false, preload=true, supportsPreload=true', async () => {
            const spy = jest.spyOn(event, 'registerContainerReport');
            await preloadTrigger.init();
            expect(spy).toHaveBeenCalled();
        });

        test('init should not register to container report when auto=false and preload=false', async () => {
            const spy = jest.spyOn(event, 'registerContainerReport');
            preloadTrigger.configuration.preload = false;
            await preloadTrigger.init();
            expect(spy).not.toHaveBeenCalled();
        });

        test('init should not register to container report when auto=false and supportsPreload=false', async () => {
            const spy = jest.spyOn(event, 'registerContainerReport');
            const unsupportingTrigger = new Trigger();
            unsupportingTrigger.log = log;
            unsupportingTrigger.configuration = {
                auto: false,
                preload: true,
            };
            await unsupportingTrigger.init();
            expect(spy).not.toHaveBeenCalled();
        });

        test('handleContainerPreload should ignore null or undefined container', async () => {
            const spyPreload = jest.spyOn(preloadTrigger, 'preload');
            await preloadTrigger.handleContainerPreload({});
            await preloadTrigger.handleContainerPreload({ container: null });
            expect(spyPreload).not.toHaveBeenCalled();
        });

        test('handleContainerPreload should ignore container with error', async () => {
            const spyPreload = jest.spyOn(preloadTrigger, 'preload');
            await preloadTrigger.handleContainerPreload({
                container: {
                    name: 'broken',
                    error: { message: 'something bad' },
                    updateAvailable: true,
                },
            });
            expect(spyPreload).not.toHaveBeenCalled();
        });

        test('handleContainerPreload should ignore container when updateAvailable is false', async () => {
            const spyPreload = jest.spyOn(preloadTrigger, 'preload');
            await preloadTrigger.handleContainerPreload({
                container: {
                    name: 'up-to-date',
                    updateAvailable: false,
                    result: { tag: '1.0.0' },
                },
            });
            expect(spyPreload).not.toHaveBeenCalled();
        });

        test('handleContainerPreload should ignore container when threshold not reached', async () => {
            const spyPreload = jest.spyOn(preloadTrigger, 'preload');
            preloadTrigger.configuration.threshold = 'patch';
            await preloadTrigger.handleContainerPreload({
                container: {
                    name: 'major-update',
                    updateAvailable: true,
                    updateKind: { kind: 'tag', semverDiff: 'major' },
                    result: { tag: '2.0.0' },
                },
            });
            expect(spyPreload).not.toHaveBeenCalled();
        });

        test('handleContainerPreload should ignore container when preload disabled by container label', async () => {
            const spyPreload = jest.spyOn(preloadTrigger, 'preload');
            await preloadTrigger.handleContainerPreload({
                container: {
                    name: 'no-preload',
                    updateAvailable: true,
                    labels: { 'wud.trigger.docker.test.preload': 'false' },
                    result: { tag: '2.0.0' },
                },
            });
            expect(spyPreload).not.toHaveBeenCalled();
        });

        test('handleContainerPreload should honor generic trigger.preload=false label', async () => {
            const spyPreload = jest.spyOn(preloadTrigger, 'preload');
            await preloadTrigger.handleContainerPreload({
                container: {
                    name: 'no-preload-generic',
                    updateAvailable: true,
                    labels: { 'wud.trigger.preload': 'false' },
                    result: { tag: '2.0.0' },
                },
            });
            expect(spyPreload).not.toHaveBeenCalled();
        });

        test('handleContainerPreload should honor trigger.preload=true label when trigger config has preload=false', async () => {
            preloadTrigger.configuration.preload = false;
            const spyPreload = jest.spyOn(preloadTrigger, 'preload');
            const container = {
                name: 'preload-by-label',
                updateAvailable: true,
                labels: { 'wud.trigger.preload': 'true' },
                result: { tag: '2.0.0' },
            };
            await preloadTrigger.handleContainerPreload({ container });
            expect(spyPreload).toHaveBeenCalledWith(container);
            expect(container.result.preloaded).toBe(true);
        });

        test('handleContainerPreload should call preload and set container.result.preloaded=true', async () => {
            const spyPreload = jest.spyOn(preloadTrigger, 'preload');
            const container = {
                name: 'ready-to-preload',
                watcher: 'local',
                updateAvailable: true,
                result: { tag: '2.0.0' },
            };
            await preloadTrigger.handleContainerPreload({ container });
            expect(spyPreload).toHaveBeenCalledWith(container);
            expect(container.result.preloaded).toBe(true);
        });

        test('handleContainerPreload should skip when container.result.preloaded is already true', async () => {
            const spyPreload = jest.spyOn(preloadTrigger, 'preload');
            const container = {
                name: 'already-preloaded',
                updateAvailable: true,
                result: { tag: '2.0.0', preloaded: true },
            };
            await preloadTrigger.handleContainerPreload({ container });
            expect(spyPreload).not.toHaveBeenCalled();
        });

        test('handleContainerPreload should catch and log preload errors without rethrowing', async () => {
            jest.spyOn(preloadTrigger, 'preload').mockRejectedValue(
                new Error('Docker daemon disconnected'),
            );
            const container = {
                name: 'fail-preload',
                watcher: 'local',
                updateAvailable: true,
                result: { tag: '2.0.0' },
            };
            await expect(
                preloadTrigger.handleContainerPreload({ container }),
            ).resolves.toBeUndefined();
            expect(container.result.preloaded).toBeUndefined();
        });

        test('handleContainerPreload should persist preloaded state via storeContainer.markContainerPreloaded', async () => {
            const markSpy = jest
                .spyOn(storeContainer, 'markContainerPreloaded')
                .mockReturnValue(undefined);
            const container = {
                id: 'c-persist-1',
                name: 'persist-preload',
                watcher: 'local',
                updateAvailable: true,
                result: { tag: '2.0.0', digest: 'sha256:abc' },
            };
            await preloadTrigger.handleContainerPreload({ container });
            expect(container.result.preloaded).toBe(true);
            expect(markSpy).toHaveBeenCalledWith(
                'c-persist-1',
                { tag: '2.0.0', digest: 'sha256:abc' },
                true,
            );
            markSpy.mockRestore();
        });

        test('handleContainerPreload should coalesce concurrent preloads across two triggers (Tier-1 single-flight)', async () => {
            const trigger2 = new PreloadCapableTrigger();
            trigger2.type = 'docker';
            trigger2.name = 'second';
            trigger2.log = log;
            trigger2.configuration = { ...preloadTrigger.configuration };

            let resolvePreload: () => void;
            const gate = new Promise<void>((resolve) => {
                resolvePreload = resolve;
            });

            const preloadSpy1 = jest
                .spyOn(preloadTrigger, 'preload')
                .mockImplementation(async () => {
                    await gate;
                });
            const preloadSpy2 = jest
                .spyOn(trigger2, 'preload')
                .mockResolvedValue(undefined);

            const container = {
                id: 'c-concurrent-1',
                name: 'shared-app',
                watcher: 'local',
                updateAvailable: true,
                result: { tag: '3.0.0' },
            };

            const p1 = preloadTrigger.handleContainerPreload({ container });
            const p2 = trigger2.handleContainerPreload({ container });

            // Release the in-flight preload
            resolvePreload!();
            await Promise.all([p1, p2]);

            expect(preloadSpy1).toHaveBeenCalledTimes(1);
            expect(preloadSpy2).not.toHaveBeenCalled();
            expect(container.result.preloaded).toBe(true);
        });

        test('handleContainerPreload should clean up single-flight entry on error and allow retry', async () => {
            const preloadSpy = jest
                .spyOn(preloadTrigger, 'preload')
                .mockRejectedValueOnce(new Error('transient registry error'))
                .mockResolvedValueOnce(undefined);

            const container = {
                id: 'c-retry-1',
                name: 'retry-app',
                watcher: 'local',
                updateAvailable: true,
                result: { tag: '2.1.0' },
            };

            await preloadTrigger.handleContainerPreload({ container });
            expect(container.result.preloaded).toBeUndefined();

            await preloadTrigger.handleContainerPreload({ container });
            expect(preloadSpy).toHaveBeenCalledTimes(2);
            expect(container.result.preloaded).toBe(true);
        });

        test('handleContainerPreload should skip when canPreload returns false without marking preloaded', async () => {
            jest.spyOn(preloadTrigger, 'canPreload').mockResolvedValue(false);
            const preloadSpy = jest.spyOn(preloadTrigger, 'preload');
            const markSpy = jest
                .spyOn(storeContainer, 'markContainerPreloaded')
                .mockReturnValue(undefined);

            const container = {
                id: 'c-cant-preload',
                name: 'unmanaged-app',
                watcher: 'local',
                updateAvailable: true,
                result: { tag: '2.0.0' },
            };

            await preloadTrigger.handleContainerPreload({ container });
            expect(preloadSpy).not.toHaveBeenCalled();
            expect(container.result.preloaded).toBeUndefined();
            expect(markSpy).not.toHaveBeenCalled();
            markSpy.mockRestore();
        });

        test('handleContainerPreload should re-preload when container.result.preloaded is stale (isPreloaded returns false) and clear DB flag on failure', async () => {
            const markSpy = jest
                .spyOn(storeContainer, 'markContainerPreloaded')
                .mockReturnValue(undefined);
            jest.spyOn(preloadTrigger, 'isPreloaded').mockResolvedValue(false);

            // Case 1: re-preload fails -> clears stale preloaded flag in memory and DB
            jest.spyOn(preloadTrigger, 'preload').mockRejectedValueOnce(
                new Error('pull failed after prune'),
            );
            const staleFailContainer = {
                id: 'c-stale-fail',
                name: 'pruned-fail-app',
                watcher: 'local',
                updateAvailable: true,
                result: { tag: '2.0.0', preloaded: true },
            };
            await preloadTrigger.handleContainerPreload({
                container: staleFailContainer,
            });
            expect(staleFailContainer.result.preloaded).toBe(false);
            expect(markSpy).toHaveBeenCalledWith(
                'c-stale-fail',
                { tag: '2.0.0', digest: undefined },
                false,
            );

            // Case 2: re-preload succeeds -> keeps preloaded=true and marks in store
            markSpy.mockClear();
            jest.spyOn(preloadTrigger, 'preload').mockResolvedValueOnce(
                undefined,
            );
            const staleOkContainer = {
                id: 'c-stale-ok',
                name: 'pruned-ok-app',
                watcher: 'local',
                updateAvailable: true,
                result: { tag: '2.0.0', preloaded: true },
            };
            await preloadTrigger.handleContainerPreload({
                container: staleOkContainer,
            });
            expect(staleOkContainer.result.preloaded).toBe(true);
            expect(markSpy).toHaveBeenCalledWith(
                'c-stale-ok',
                { tag: '2.0.0', digest: undefined },
                true,
            );
            markSpy.mockRestore();
        });
    });

    test('supportsSimulation should default to true on base Trigger', () => {
        expect(trigger.supportsSimulation()).toBe(true);
    });

    describe('supportsBatch', () => {
        test('should be false on base Trigger (no triggerBatch implementation)', () => {
            expect(trigger.supportsBatch()).toBe(false);
        });

        test('should be true when a subclass implements triggerBatch', () => {
            class BatchTrigger extends Trigger {
                async triggerBatch() {}
            }
            expect(new BatchTrigger().supportsBatch()).toBe(true);
        });

        test('should be false when a subclass only implements trigger', () => {
            class SingleTrigger extends Trigger {
                async trigger() {}
            }
            expect(new SingleTrigger().supportsBatch()).toBe(false);
        });
    });
});
