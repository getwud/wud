import {
    getImageVersion,
    isVersionSource,
    workloadVersion,
} from './versionSource';

const config = {
    Labels: { 'app.version': 'v1.2.3-rc.1+linux-x64' },
    Env: ['APP_OLD=9.0', 'APP=2026.12', 'UNRELATED=private'],
};

test('read exactly the selected image setting', () => {
    expect(getImageVersion('label:app.version', config)).toBe(
        'v1.2.3-rc.1+linux-x64',
    );
    expect(getImageVersion('env:APP', config)).toBe('2026.12');
    expect(getImageVersion('label:APP', config)).toBeUndefined();
    expect(getImageVersion('env:app', config)).toBeUndefined();
    expect(getImageVersion('env:APP')).toBeUndefined();
    expect(getImageVersion('label:missing')).toBeUndefined();
    expect(
        getImageVersion('env:APP', { Env: ['APP=1.0', 'APP=2.0'] }),
    ).toBeUndefined();
    expect(
        getImageVersion('label:key', { Labels: Object.create({ key: '1.0' }) }),
    ).toBeUndefined();
});

test('a tag selector never reads the image environment', () => {
    expect(isVersionSource('tag:semver')).toBe(true);
    expect(
        getImageVersion('tag:semver', { Env: ['semver=9.9.9'] }),
    ).toBeUndefined();
    expect(isVersionSource('tag:SemVer')).toBe(false);
    expect(isVersionSource('tag:stable')).toBe(false);
});

test('workload defaults only apply without a selector', () => {
    const labels = { 'org.opencontainers.image.version': '  native  ' };
    expect(workloadVersion(undefined, labels, 'k8s')).toBe('native');
    expect(workloadVersion(undefined, {}, ' k8s ')).toBe('k8s');
    expect(workloadVersion(undefined, {}, ' ')).toBeUndefined();
    expect(workloadVersion('', labels, 'k8s')).toBeUndefined();
});

test.each([
    '',
    'env:',
    'Env:APP',
    'env:2BAD',
    'env:APP=',
    'label:a:b',
    'label:../x',
    'env:APP\n',
    'image:version',
    'label:' + 'a'.repeat(123),
])('reject invalid selector %p', (source) => {
    expect(isVersionSource(source)).toBe(false);
    expect(getImageVersion(source, config)).toBeUndefined();
});

test.each(['5.1.4_v2.0.11', 'v5.1_2.0.11.1', '1.2_3.' + '4'.repeat(58)])(
    'preserve compound image version %s',
    (value) => {
        expect(getImageVersion('label:app', { Labels: { app: value } })).toBe(
            value,
        );
    },
);

test.each([
    '',
    'latest',
    '5.1.4_',
    '5.1.4_secret',
    '5.1.4_v2',
    '5.1.4_2.0_3.0',
    '5.1.4_2.0.11-beta',
    '5.1.4_2.0.11.1.2',
    '1.2_3.' + '4'.repeat(59),
    '1',
    '1.0\n',
    ' 1.0',
    '1.2-<script>',
    '2.3+../path',
    '2.1.0=secret',
    '1.2-' + 'a'.repeat(61),
])('reject invalid version %p', (value) => {
    expect(
        getImageVersion('env:APP', { Env: ['APP=' + value] }),
    ).toBeUndefined();
});
