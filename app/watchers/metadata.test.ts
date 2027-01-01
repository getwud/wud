import {
    WUD_META_KEYS,
    KEY_WATCH,
    KEY_TAG_INCLUDE,
    KEY_WATCH_DELAY,
    KEY_TAG_DELAY,
    buildPrefixedMetaKeys,
    getPrefixedMetaValue,
    extractDelayLabels,
    extractCommonWudMetadata,
} from './metadata';
import * as dockerLabel from './providers/docker/label';
import * as swarmLabel from './providers/swarm/label';
import * as k8sAnnotation from './providers/kubernetes/annotation';
import * as nomadAnnotation from './providers/nomad/annotation';

describe('watchers/metadata', () => {
    describe('WUD_META_KEYS and KEY_* constants', () => {
        test('exports canonical key suffixes', () => {
            expect(WUD_META_KEYS.watch).toBe('watch');
            expect(WUD_META_KEYS.tagInclude).toBe('tag.include');
            expect(WUD_META_KEYS.watchDelay).toBe('watch.delay');
            expect(WUD_META_KEYS.tagDelay).toBe('tag.delay');
            expect(KEY_WATCH).toBe(WUD_META_KEYS.watch);
            expect(KEY_TAG_INCLUDE).toBe(WUD_META_KEYS.tagInclude);
            expect(KEY_WATCH_DELAY).toBe(WUD_META_KEYS.watchDelay);
            expect(KEY_TAG_DELAY).toBe(WUD_META_KEYS.tagDelay);
        });
    });

    describe('buildPrefixedMetaKeys', () => {
        test('builds prefixed keys from default WUD_META_KEYS', () => {
            const keys = buildPrefixedMetaKeys('getwud.app/');
            expect(keys.watch).toBe('getwud.app/watch');
            expect(keys.tagInclude).toBe('getwud.app/tag.include');
            expect(keys.watchDelayStrategy).toBe(
                'getwud.app/watch.delay.strategy',
            );
            expect(Object.keys(keys)).toEqual(Object.keys(WUD_META_KEYS));
        });

        test('builds prefixed keys from a custom key map', () => {
            const keys = buildPrefixedMetaKeys('custom.', {
                foo: 'bar',
                baz: 'qux.sub',
            });
            expect(keys).toEqual({
                foo: 'custom.bar',
                baz: 'custom.qux.sub',
            });
        });
    });

    describe('getPrefixedMetaValue', () => {
        const prefixes = ['getwud.app/', 'wud.', 'wud/', 'wud.getwud.io/'];

        test('returns undefined for undefined, null, or empty maps', () => {
            expect(
                getPrefixedMetaValue(undefined, 'watch', prefixes),
            ).toBeUndefined();
            expect(
                getPrefixedMetaValue(null, 'watch', prefixes),
            ).toBeUndefined();
            expect(getPrefixedMetaValue({}, 'watch', prefixes)).toBeUndefined();
        });

        test('resolves prefixes in priority order', () => {
            expect(
                getPrefixedMetaValue(
                    {
                        'wud.getwud.io/watch': 'legacy',
                        'wud/watch': 'slash',
                        'wud.watch': 'dot',
                        'getwud.app/watch': 'canonical',
                    },
                    'watch',
                    prefixes,
                ),
            ).toBe('canonical');

            expect(
                getPrefixedMetaValue(
                    {
                        'wud.getwud.io/watch': 'legacy',
                        'wud/watch': 'slash',
                        'wud.watch': 'dot',
                    },
                    'watch',
                    prefixes,
                ),
            ).toBe('dot');

            expect(
                getPrefixedMetaValue(
                    {
                        'wud.getwud.io/watch': 'legacy',
                        'wud/watch': 'slash',
                    },
                    'watch',
                    prefixes,
                ),
            ).toBe('slash');

            expect(
                getPrefixedMetaValue(
                    {
                        'wud.getwud.io/watch': 'legacy',
                    },
                    'watch',
                    prefixes,
                ),
            ).toBe('legacy');
        });

        test('preserves empty string values as defined hits', () => {
            expect(
                getPrefixedMetaValue(
                    {
                        'getwud.app/display.name': '',
                        'wud.display.name': 'Fallback',
                    },
                    'display.name',
                    prefixes,
                ),
            ).toBe('');
        });

        test('gives per-item override precedence over base key across prefixes', () => {
            const map = {
                'getwud.app/display.name': 'Global',
                'wud/display.name.worker': 'Worker',
            };
            expect(
                getPrefixedMetaValue(map, 'display.name', prefixes, 'worker'),
            ).toBe('Worker');
            expect(
                getPrefixedMetaValue(map, 'display.name', prefixes, 'web'),
            ).toBe('Global');
        });

        test('applies prefix priority among multiple per-item overrides', () => {
            const map = {
                'wud/display.name.worker': 'Slash Worker',
                'getwud.app/display.name.worker': 'Canonical Worker',
            };
            expect(
                getPrefixedMetaValue(map, 'display.name', prefixes, 'worker'),
            ).toBe('Canonical Worker');
        });

        test('strips known prefix by default and respects stripKnownPrefix=false', () => {
            const map = {
                'getwud.app/watch': 'true',
            };
            expect(getPrefixedMetaValue(map, 'wud.watch', prefixes)).toBe(
                'true',
            );
            expect(
                getPrefixedMetaValue(map, 'wud.watch', prefixes, undefined, {
                    stripKnownPrefix: false,
                }),
            ).toBeUndefined();
        });

        test('does not fall back to direct key unless fallbackDirect=true', () => {
            const map = {
                watch: 'direct',
                'custom.alt': 'alt',
            };
            expect(
                getPrefixedMetaValue(map, 'watch', prefixes),
            ).toBeUndefined();
            expect(
                getPrefixedMetaValue(map, 'watch', prefixes, undefined, {
                    fallbackDirect: true,
                }),
            ).toBe('direct');
            expect(
                getPrefixedMetaValue(map, 'missing', prefixes, undefined, {
                    fallbackDirect: true,
                    fallbackKey: 'custom.alt',
                }),
            ).toBe('alt');
        });
    });

    describe('extractDelayLabels and extractCommonWudMetadata', () => {
        test('extracts delay labels with watch.delay taking precedence over tag.delay', () => {
            const map: Record<string, string> = {
                'watch.delay': '24h',
                'tag.delay': '12h',
                'watch.delay.patch': '1h',
                'watch.delay.minor': '6h',
                'watch.delay.major': '48h',
                'watch.delay.from': 'detected',
                'watch.delay.strategy': 'matured',
            };
            expect(extractDelayLabels((k) => map[k])).toEqual({
                delay: '24h',
                delayPatch: '1h',
                delayMinor: '6h',
                delayMajor: '48h',
                delayFrom: 'detected',
                delayStrategy: 'matured',
            });
        });

        test('falls back to tag.delay when watch.delay is unset or empty', () => {
            expect(
                extractDelayLabels((k) =>
                    k === 'tag.delay' ? '12h' : undefined,
                ).delay,
            ).toBe('12h');
            expect(
                extractDelayLabels((k) =>
                    k === 'watch.delay'
                        ? ''
                        : k === 'tag.delay'
                          ? '12h'
                          : undefined,
                ).delay,
            ).toBe('12h');
        });

        test('extractCommonWudMetadata resolves all common fields', () => {
            const map: Record<string, string> = {
                'tag.include': '^1\\.',
                'tag.exclude': 'alpha',
                'tag.transform': '^v(.+)$ => $1',
                'link.template': 'https://example.com/${major}',
                'link.changelog': 'https://example.com/changelog',
                'link.upstream': 'https://example.com/repo',
                'link.doc': 'https://example.com/docs',
                'display.name': 'My Service',
                'display.icon': 'mdi:rocket',
                'trigger.include': 'slack',
                'trigger.exclude': 'mqtt',
                stack: 'prod',
                'watch.delay': '2h',
            };
            expect(extractCommonWudMetadata((k) => map[k])).toEqual({
                includeTags: '^1\\.',
                excludeTags: 'alpha',
                transformTags: '^v(.+)$ => $1',
                linkTemplate: 'https://example.com/${major}',
                changelogUrl: 'https://example.com/changelog',
                upstreamUrl: 'https://example.com/repo',
                documentationUrl: 'https://example.com/docs',
                displayName: 'My Service',
                displayIcon: 'mdi:rocket',
                triggerInclude: 'slack',
                triggerExclude: 'mqtt',
                stack: 'prod',
                delayLabels: {
                    delay: '2h',
                    delayPatch: undefined,
                    delayMinor: undefined,
                    delayMajor: undefined,
                    delayFrom: undefined,
                    delayStrategy: undefined,
                },
            });
        });
    });

    describe('watcher metadata wrapper backward compatibility', () => {
        test('docker/label exports all Docker & rollback labels', () => {
            expect(dockerLabel.wudWatch).toBe('wud.watch');
            expect(dockerLabel.wudWatchDelayStrategy).toBe(
                'wud.watch.delay.strategy',
            );
            expect(dockerLabel.dockerComposeProject).toBe(
                'com.docker.compose.project',
            );
            expect(dockerLabel.wudRollbackEnable).toBe('wud.rollback.enable');
            expect(dockerLabel.wudRollbackWindow).toBe('wud.rollback.window');
            expect(dockerLabel.wudRollbackInterval).toBe(
                'wud.rollback.interval',
            );
            expect(dockerLabel.wudRollbackGrace).toBe('wud.rollback.grace');
        });

        test('swarm/label preserves prefixes, constants, and direct fallback', () => {
            expect(swarmLabel.SWARM_LABEL_PREFIXES).toEqual([
                'getwud.app/',
                'wud.',
                'wud/',
                'wud.getwud.io/',
            ]);
            expect(swarmLabel.wudWatch).toBe('wud.watch');
            expect(swarmLabel.wudWatchCanonical).toBe('getwud.app/watch');
            expect(swarmLabel.dockerStackNamespace).toBe(
                'com.docker.stack.namespace',
            );
            expect(swarmLabel.dockerStackImage).toBe('com.docker.stack.image');
            expect(swarmLabel.getLabelValue({ custom: 'val' }, 'custom')).toBe(
                'val',
            );
        });

        test('kubernetes/annotation preserves prefixes and rejects unprefixed keys', () => {
            expect(k8sAnnotation.ANNOTATION_PREFIXES).toEqual([
                'getwud.app/',
                'wud/',
                'wud.getwud.io/',
            ]);
            expect(k8sAnnotation.wudWatch).toBe('getwud.app/watch');
            expect(
                k8sAnnotation.getAnnotationValue({ watch: 'true' }, 'watch'),
            ).toBeUndefined();
        });

        test('nomad/annotation preserves prefixes, 3-arg/4-arg task overrides, and fallback', () => {
            expect(nomadAnnotation.NOMAD_META_PREFIXES).toEqual([
                'getwud.app/',
                'getwud.app.',
                'wud.',
                'wud/',
                'wud.getwud.io/',
            ]);
            expect(nomadAnnotation.wudWatch).toBe('wud.watch');
            expect(nomadAnnotation.wudWatchCanonical).toBe('getwud.app/watch');
            expect(
                nomadAnnotation.getMetaValue(
                    {
                        'getwud.app.display.name.api': 'API Task',
                        'wud.display.name': 'Global',
                    },
                    'display.name',
                    'api',
                ),
            ).toBe('API Task');
            expect(
                nomadAnnotation.getMetaValue(
                    { 'custom.fallback': 'ok' },
                    'wud.missing',
                    'custom.fallback',
                ),
            ).toBe('ok');
        });
    });
});
