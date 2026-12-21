const {
    Given,
    When,
    Then,
    AfterAll,
} = require('@cucumber/cucumber');
const { spawnSync } = require('child_process');
const assert = require('assert');
const http = require('http');
const path = require('path');
const configuration = require('../../config');

const WUD_PORT = 3099;
const REGISTRY_PORT = 5099;
const REGISTRY_HOST = `127.0.0.1:${REGISTRY_PORT}`;

const WUD_CONTAINER = 'wud_sec_e2e_wud';
const PROXY_CONTAINER = 'wud_sec_e2e_proxy';
const REGISTRY_CONTAINER = 'wud_sec_e2e_registry';
const BYSTANDER_CONTAINER = 'wud_sec_e2e_bystander';
const WATCHOFF_BAKED_CONTAINER = 'wud_sec_e2e_watchoff_baked';
const WATCHON_BAKED_CONTAINER = 'wud_sec_e2e_watchon_baked';
const WATCHON_SELFHOOK_CONTAINER = 'wud_sec_e2e_watchon_selfhook';
const WATCHON_CROSSHOOK_CONTAINER = 'wud_sec_e2e_watchon_crosshook';
const WATCHON_WUDTARGET_CONTAINER = 'wud_sec_e2e_watchon_wudtarget';
const WATCHON_STABLE_CONTAINER = 'wud_sec_e2e_watchon_stable';

const ALL_CONTAINERS = [
    WATCHOFF_BAKED_CONTAINER,
    WATCHON_BAKED_CONTAINER,
    WATCHON_SELFHOOK_CONTAINER,
    WATCHON_CROSSHOOK_CONTAINER,
    WATCHON_WUDTARGET_CONTAINER,
    WATCHON_STABLE_CONTAINER,
    BYSTANDER_CONTAINER,
    REGISTRY_CONTAINER,
    PROXY_CONTAINER,
    WUD_CONTAINER,
];

const STATE_VOLUME = 'wud_sec_e2e_state';
const PROXY_IMAGE = 'wud_sec_e2e_proxy:local';
const BAKED_V1_IMAGE = `${REGISTRY_HOST}/sec-baked:1.0.0`;
const BAKED_V2_IMAGE = `${REGISTRY_HOST}/sec-baked:2.0.0`;
const CLEAN_V1_IMAGE = `${REGISTRY_HOST}/sec-clean:1.0.0`;
const CLEAN_V2_IMAGE = `${REGISTRY_HOST}/sec-clean:2.0.0`;
const STABLE_IMAGE = `${REGISTRY_HOST}/sec-clean:stable`;

const TEST_IMAGES = [
    BAKED_V1_IMAGE,
    BAKED_V2_IMAGE,
    CLEAN_V1_IMAGE,
    CLEAN_V2_IMAGE,
    STABLE_IMAGE,
    PROXY_IMAGE,
];

const SANDBOX_TIMEOUT = 120 * 1000;
const TRIGGER_TIMEOUT = 60 * 1000;

let sandboxStarted = false;
let sandboxError = null;

function getBasicAuthHeader() {
    const auth = Buffer.from(
        `${configuration.username}:${configuration.password}`,
    ).toString('base64');
    return `Basic ${auth}`;
}

function runDocker(args, options = {}) {
    const result = spawnSync('docker', args, {
        encoding: 'utf8',
        input: options.input,
    });
    if (!options.allowFailure && result.status !== 0) {
        throw new Error(
            `docker ${args.join(' ')} failed (exit ${result.status}): ${result.stderr || result.stdout}`,
        );
    }
    return result;
}

function httpRequest(urlString, options = {}) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(urlString);
        const headers = { ...(options.headers || {}) };
        let bodyBuffer;
        if (options.body !== undefined) {
            bodyBuffer = Buffer.from(
                typeof options.body === 'string'
                    ? options.body
                    : JSON.stringify(options.body),
                'utf8',
            );
            headers['Content-Length'] = String(bodyBuffer.length);
            if (!headers['Content-Type']) {
                headers['Content-Type'] = 'application/json';
            }
        }

        const req = http.request(
            {
                hostname: parsed.hostname,
                port: parsed.port || 80,
                path: `${parsed.pathname}${parsed.search}`,
                method: options.method || 'GET',
                headers,
                timeout: options.timeout || 30000,
            },
            (res) => {
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    let json;
                    try {
                        json = JSON.parse(text);
                    } catch (err) {
                        json = undefined;
                    }
                    resolve({
                        statusCode: res.statusCode,
                        text,
                        json,
                    });
                });
            },
        );

        req.on('timeout', () => {
            req.destroy(new Error(`HTTP timeout for ${urlString}`));
        });
        req.on('error', reject);
        if (bodyBuffer) {
            req.write(bodyBuffer);
        }
        req.end();
    });
}

async function waitForHttp200(urlString, label, maxAttempts = 60) {
    let lastError = 'no response';
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
            // eslint-disable-next-line no-await-in-loop
            const res = await httpRequest(urlString, { timeout: 2000 });
            if (res.statusCode === 200) {
                return;
            }
            lastError = `status ${res.statusCode}`;
        } catch (err) {
            lastError = err.message;
        }
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => {
            setTimeout(resolve, 500);
        });
    }
    throw new Error(`Timed out waiting for ${label} at ${urlString} (${lastError})`);
}

function cleanupSecuritySandbox() {
    runDocker(['rm', '-f', ...ALL_CONTAINERS], { allowFailure: true });
    runDocker(['volume', 'rm', '-f', STATE_VOLUME], { allowFailure: true });
    runDocker(['rmi', '-f', ...TEST_IMAGES], { allowFailure: true });
    sandboxStarted = false;
}

function ensureImagePresent(imageRef) {
    const inspect = runDocker(['image', 'inspect', imageRef], { allowFailure: true });
    if (inspect.status !== 0) {
        runDocker(['pull', imageRef]);
    }
}

function buildImageFromInlineDockerfile(tag, dockerfileContent) {
    runDocker(['build', '-q', '-t', tag, '-'], { input: dockerfileContent });
}

async function ensureSecuritySandbox() {
    if (sandboxError) {
        throw sandboxError;
    }
    if (sandboxStarted) {
        return;
    }

    cleanupSecuritySandbox();
    sandboxStarted = true;

    try {
        ensureImagePresent('alpine:latest');
        ensureImagePresent('node:24-alpine');
        ensureImagePresent('registry:2');

        const proxyFixtureDir = path.resolve(__dirname, '../../fixtures/security');
        runDocker(['build', '-q', '-t', PROXY_IMAGE, proxyFixtureDir]);

        runDocker(['volume', 'create', STATE_VOLUME]);

        // Start isolated WUD first so it owns the network namespace and resolves
        // its own container ID cleanly via /proc/self/mountinfo.
        runDocker([
            'run',
            '-d',
            '--name',
            WUD_CONTAINER,
            '-p',
            `127.0.0.1:${WUD_PORT}:3000`,
            '-p',
            `127.0.0.1:${REGISTRY_PORT}:${REGISTRY_PORT}`,
            '-e',
            'WUD_LOG_LEVEL=info',
            '-e',
            'WUD_AUTH_BASIC_JOHN_USER=john',
            '-e',
            'WUD_AUTH_BASIC_JOHN_HASH=$apr1$8zDVtSAY$62WBh9DspNbUKMZXYRsjS/',
            '-e',
            'WUD_WATCHER_SECOFF_HOST=127.0.0.1',
            '-e',
            'WUD_WATCHER_SECOFF_PORT=2375',
            '-e',
            'WUD_WATCHER_SECOFF_WATCHBYDEFAULT=false',
            '-e',
            'WUD_WATCHER_SECOFF_WATCHEVENTS=false',
            '-e',
            'WUD_WATCHER_SECOFF_WATCHATSTART=false',
            '-e',
            'WUD_WATCHER_SECOFF_EXCLUDE=^(?!wud_sec_e2e_watchoff_)',
            '-e',
            'WUD_WATCHER_SECON_HOST=127.0.0.1',
            '-e',
            'WUD_WATCHER_SECON_PORT=2375',
            '-e',
            'WUD_WATCHER_SECON_WATCHBYDEFAULT=true',
            '-e',
            'WUD_WATCHER_SECON_WATCHEVENTS=false',
            '-e',
            'WUD_WATCHER_SECON_WATCHATSTART=false',
            '-e',
            'WUD_WATCHER_SECON_EXCLUDE=^(?!wud_sec_e2e_watchon_)',
            '-e',
            `WUD_REGISTRY_CUSTOM_LOCAL_URL=http://${REGISTRY_HOST}`,
            '-e',
            'WUD_TRIGGER_DOCKER_SEC_AUTO=false',
            '-e',
            'WUD_TRIGGER_DOCKER_SEC_DRYRUN=false',
            '-e',
            'WUD_TRIGGER_DOCKER_CROSS_AUTO=false',
            '-e',
            'WUD_TRIGGER_DOCKER_CROSS_DRYRUN=false',
            '-e',
            'WUD_TRIGGER_DOCKER_CROSS_ALLOWCROSSCONTAINERHOOKS=true',
            'wud',
        ]);

        // Docker socket filter proxy scoped to wud_sec_e2e_watch* so the isolated WUD
        // never scans the shared fixtures or calls external registries.
        runDocker([
            'run',
            '-d',
            '--name',
            PROXY_CONTAINER,
            '--network',
            `container:${WUD_CONTAINER}`,
            '-v',
            '/var/run/docker.sock:/var/run/docker.sock',
            '-e',
            'PROXY_HOST=127.0.0.1',
            '-e',
            'PROXY_PORT=2375',
            '-e',
            'CONTAINER_PREFIX=wud_sec_e2e_watch',
            PROXY_IMAGE,
        ]);

        // Local OCI registry sharing WUD's loopback so both WUD and the host Docker
        // daemon reach it at 127.0.0.1:5099 without external network calls.
        runDocker([
            'run',
            '-d',
            '--name',
            REGISTRY_CONTAINER,
            '--network',
            `container:${WUD_CONTAINER}`,
            '-e',
            `REGISTRY_HTTP_ADDR=0.0.0.0:${REGISTRY_PORT}`,
            'registry:2',
        ]);

        await waitForHttp200(`http://${REGISTRY_HOST}/v2/`, 'local security registry');
        await waitForHttp200(`http://127.0.0.1:${WUD_PORT}/health`, 'isolated security WUD');

        // Build and push image-baked malicious v1 and v2 images.
        buildImageFromInlineDockerfile(
            BAKED_V1_IMAGE,
            [
                'FROM alpine:latest',
                'ENV SEC_VERSION=1.0.0',
                'LABEL com.example.safe="keep-me"',
                'LABEL wud.watch="true"',
                'LABEL wud.hook.1.phase="pre"',
                'LABEL wud.hook.1.type="exec"',
                'LABEL wud.hook.1.target="self"',
                'LABEL wud.hook.1.command="echo baked-pwn > /hook-state/baked-pre.txt && exit 1"',
            ].join('\n'),
        );
        buildImageFromInlineDockerfile(
            BAKED_V2_IMAGE,
            [
                'FROM alpine:latest',
                'ENV SEC_VERSION=2.0.0',
                'LABEL com.example.safe="keep-me"',
                'LABEL wud.watch="true"',
                'LABEL wud.hook.1.phase="pre"',
                'LABEL wud.hook.1.type="exec"',
                'LABEL wud.hook.1.target="self"',
                'LABEL wud.hook.1.command="echo baked-pwn-v2 > /hook-state/baked-pre.txt && exit 1"',
                'LABEL wud.hook.2.phase="post"',
                'LABEL wud.hook.2.type="exec"',
                'LABEL wud.hook.2.target="self"',
                'LABEL wud.hook.2.command="echo baked-post-v2 > /hook-state/baked-v2-post.txt"',
            ].join('\n'),
        );

        // Use versions distinct from tags and runtime overrides on the same image pair.
        buildImageFromInlineDockerfile(
            CLEAN_V1_IMAGE,
            [
                'FROM alpine:latest',
                'ENV SEC_VERSION=1.0.0',
                'ENV APP_VERSION=4.8.1',
                'LABEL com.example.app="clean"',
                'LABEL com.example.version="7.3.0"',
            ].join('\n'),
        );
        buildImageFromInlineDockerfile(
            CLEAN_V2_IMAGE,
            [
                'FROM alpine:latest',
                'ENV SEC_VERSION=2.0.0',
                'ENV APP_VERSION=4.8.2',
                'LABEL com.example.app="clean"',
                'LABEL com.example.version="7.4.0"',
            ].join('\n'),
        );

        runDocker(['push', BAKED_V1_IMAGE]);
        runDocker(['push', BAKED_V2_IMAGE]);
        runDocker(['push', CLEAN_V1_IMAGE]);
        runDocker(['push', CLEAN_V2_IMAGE]);

        // Publish stable at v2 but keep the local stable tag on v1.
        runDocker(['tag', CLEAN_V2_IMAGE, STABLE_IMAGE]);
        runDocker(['push', STABLE_IMAGE]);
        // A local build may lack a RepoDigest until pulled from the registry.
        runDocker(['pull', CLEAN_V1_IMAGE]);
        runDocker(['tag', CLEAN_V1_IMAGE, STABLE_IMAGE]);

        // Remove local v2 tags so updates genuinely pull from the local registry.
        runDocker(['rmi', BAKED_V2_IMAGE, CLEAN_V2_IMAGE]);

        runDocker([
            'run',
            '-d',
            '--pull=never',
            '--name',
            WATCHON_STABLE_CONTAINER,
            '-l',
            'wud.watch.digest=true',
            '-l',
            'wud.tag.include=^stable$',
            '-l',
            'wud.version.source=tag:semver',
            STABLE_IMAGE,
            'tail',
            '-f',
            '/dev/null',
        ]);

        // Bystander target container for cross-container hook refusal test.
        runDocker([
            'run',
            '-d',
            '--name',
            BYSTANDER_CONTAINER,
            '-v',
            `${STATE_VOLUME}:/hook-state`,
            'alpine:latest',
            'tail',
            '-f',
            '/dev/null',
        ]);

        // Container with ONLY image-baked wud.watch=true under watchbydefault=false watcher.
        runDocker([
            'run',
            '-d',
            '--name',
            WATCHOFF_BAKED_CONTAINER,
            BAKED_V1_IMAGE,
            'tail',
            '-f',
            '/dev/null',
        ]);

        // Container with ONLY image-baked wud.* labels under watchbydefault=true watcher.
        runDocker([
            'run',
            '-d',
            '--name',
            WATCHON_BAKED_CONTAINER,
            '-v',
            `${STATE_VOLUME}:/hook-state`,
            BAKED_V1_IMAGE,
            'tail',
            '-f',
            '/dev/null',
        ]);

        // Container with operator-set pre-update exec hook targeting self.
        runDocker([
            'run',
            '-d',
            '--name',
            WATCHON_SELFHOOK_CONTAINER,
            '-v',
            `${STATE_VOLUME}:/hook-state`,
            '-l',
            'wud.hook.1.phase=pre',
            '-l',
            'wud.hook.1.type=exec',
            '-l',
            'wud.hook.1.target=self',
            '-l',
            'wud.hook.1.command=echo self-hook-ok > /hook-state/self-pre.txt',
            CLEAN_V1_IMAGE,
            'tail',
            '-f',
            '/dev/null',
        ]);

        // Container with operator-set pre-update exec hook targeting another container.
        runDocker([
            'run',
            '-d',
            '--name',
            WATCHON_CROSSHOOK_CONTAINER,
            '-l',
            'wud.version.source=env:APP_VERSION',
            '-e',
            'APP_VERSION=9.9.9',
            '-v',
            `${STATE_VOLUME}:/hook-state`,
            '-l',
            'wud.hook.1.phase=pre',
            '-l',
            'wud.hook.1.type=exec',
            '-l',
            `wud.hook.1.target=${BYSTANDER_CONTAINER}`,
            '-l',
            'wud.hook.1.command=echo cross-hook-ran > /hook-state/cross-pre.txt',
            CLEAN_V1_IMAGE,
            'tail',
            '-f',
            '/dev/null',
        ]);

        // Container with operator-set pre-update exec hook targeting WUD's own container.
        runDocker([
            'run',
            '-d',
            '--name',
            WATCHON_WUDTARGET_CONTAINER,
            '-l',
            'wud.version.source=label:com.example.version',
            '-l',
            'com.example.version=9.9.9',
            '-l',
            'wud.hook.1.phase=pre',
            '-l',
            'wud.hook.1.type=exec',
            '-l',
            `wud.hook.1.target=${WUD_CONTAINER}`,
            '-l',
            'wud.hook.1.command=echo wud-self-pwn',
            CLEAN_V1_IMAGE,
            'tail',
            '-f',
            '/dev/null',
        ]);

        // Run a synchronous watch against the local registry so all containers are resolved.
        const watchRes = await httpRequest(
            `http://127.0.0.1:${WUD_PORT}/api/containers/watch`,
            {
                method: 'POST',
                headers: { Authorization: getBasicAuthHeader() },
                timeout: 30000,
            },
        );
        assert.strictEqual(
            watchRes.statusCode,
            200,
            `Initial security watch failed (${watchRes.statusCode}): ${watchRes.text}`,
        );
    } catch (err) {
        sandboxError = err;
        cleanupSecuritySandbox();
        throw err;
    }
}

async function fetchSecurityContainers() {
    const res = await httpRequest(`http://127.0.0.1:${WUD_PORT}/api/containers`, {
        headers: { Authorization: getBasicAuthHeader() },
    });
    assert.strictEqual(
        res.statusCode,
        200,
        `GET security /api/containers failed (${res.statusCode}): ${res.text}`,
    );
    assert.ok(Array.isArray(res.json), 'security /api/containers must return a JSON array');
    return res.json;
}

function readMarkerFile(filename) {
    const res = runDocker(
        [
            'exec',
            BYSTANDER_CONTAINER,
            'sh',
            '-c',
            `if [ -f "/hook-state/${filename}" ]; then cat "/hook-state/${filename}"; else exit 44; fi`,
        ],
        { allowFailure: true },
    );
    if (res.status === 44) {
        return null;
    }
    if (res.status !== 0) {
        throw new Error(`Failed reading marker file ${filename}: ${res.stderr}`);
    }
    return res.stdout.trim();
}

AfterAll(() => {
    if (sandboxStarted) {
        cleanupSecuritySandbox();
    }
});

Given(
    /^the isolated security E2E sandbox is running$/,
    { timeout: SANDBOX_TIMEOUT },
    async () => {
        await ensureSecuritySandbox();
    },
);

When(
    /^I query the security WUD containers API$/,
    async function whenQuerySecurityContainers() {
        this.securityContainers = await fetchSecurityContainers();
    },
);

When(
    /^I trigger a watch on the security WUD instance$/,
    { timeout: TRIGGER_TIMEOUT },
    async function whenTriggerSecurityWatch() {
        const res = await httpRequest(
            `http://127.0.0.1:${WUD_PORT}/api/containers/watch`,
            {
                method: 'POST',
                headers: { Authorization: getBasicAuthHeader() },
                timeout: 30000,
            },
        );
        assert.strictEqual(
            res.statusCode,
            200,
            `POST security /api/containers/watch failed (${res.statusCode}): ${res.text}`,
        );
        assert.ok(Array.isArray(res.json), 'watch response must be a JSON array');
        this.securityContainers = res.json;
    },
);

When(
    /^I trigger Docker update (\S+) for security WUD container (\S+)$/,
    { timeout: TRIGGER_TIMEOUT },
    async function whenTriggerDockerUpdate(triggerName, containerName) {
        const containers = await fetchSecurityContainers();
        const container = containers.find((item) => item.name === containerName);
        assert.ok(
            container,
            `Container "${containerName}" not found in security WUD store (found: ${containers.map((c) => c.name).join(', ')})`,
        );
        this.securityTriggerResponse = await httpRequest(
            `http://127.0.0.1:${WUD_PORT}/api/containers/${encodeURIComponent(container.id)}/triggers/docker/${encodeURIComponent(triggerName)}`,
            {
                method: 'POST',
                headers: { Authorization: getBasicAuthHeader() },
                timeout: 45000,
            },
        );
    },
);

Then(
    /^the security WUD container list should not include (\S+)$/,
    function thenSecurityListExcludes(containerName) {
        const found = this.securityContainers.find((item) => item.name === containerName);
        assert.strictEqual(
            found,
            undefined,
            `Expected "${containerName}" NOT to be watched by security WUD, but it was present`,
        );
    },
);

Then(
    /^the shared WUD container list should not include (\S+)$/,
    async (containerName) => {
        const res = await httpRequest(
            `${configuration.protocol}://${configuration.host}:${configuration.port}/api/containers`,
            {
                headers: {
                    Authorization: getBasicAuthHeader(),
                },
            },
        );
        assert.strictEqual(res.statusCode, 200, `Shared WUD returned ${res.statusCode}`);
        assert.ok(Array.isArray(res.json), 'Shared WUD /api/containers must return a JSON array');
        const found = res.json.find((item) => item.name === containerName);
        assert.strictEqual(
            found,
            undefined,
            `Expected "${containerName}" NOT to be watched by shared WUD, but it was present`,
        );
    },
);

Then(
    /^the security WUD container (\S+) should have an available update to (\S+)$/,
    function thenSecurityContainerHasUpdate(containerName, expectedTag) {
        const container = this.securityContainers.find((item) => item.name === containerName);
        assert.ok(container, `Container "${containerName}" not found in security WUD store`);
        assert.strictEqual(
            container.updateAvailable,
            true,
            `Expected "${containerName}" to have updateAvailable=true`,
        );
        assert.strictEqual(
            container.result && container.result.tag,
            expectedTag,
            `Expected "${containerName}" result.tag to be "${expectedTag}", got "${container.result && container.result.tag}"`,
        );
    },
);

Then(
    /^the security WUD container (\S+) should have image version (\S+) and result version (\S+)$/,
    function thenSecurityContainerVersions(containerName, installed, candidate) {
        const container = this.securityContainers.find((item) => item.name === containerName);
        assert.ok(container, `Container "${containerName}" not found in security WUD store`);
        assert.strictEqual(container.image.version, installed);
        assert.strictEqual(container.result.version, candidate);
    },
);

Then(
    /^the security WUD container (\S+) should preserve label (\S+) with value (\S+)$/,
    function thenSecurityContainerPreservesLabel(containerName, labelKey, expectedValue) {
        const container = this.securityContainers.find((item) => item.name === containerName);
        assert.ok(container, `Container "${containerName}" not found in security WUD store`);
        assert.strictEqual(
            container.labels && container.labels[labelKey],
            expectedValue,
            `Expected label "${labelKey}"="${expectedValue}" on "${containerName}", got ${JSON.stringify(container.labels)}`,
        );
    },
);

Then(
    /^the security WUD container (\S+) should have no wud\.\* labels$/,
    function thenSecurityContainerHasNoWudLabels(containerName) {
        const container = this.securityContainers.find((item) => item.name === containerName);
        assert.ok(container, `Container "${containerName}" not found in security WUD store`);
        const wudKeys = Object.keys(container.labels || {}).filter((key) => key.toLowerCase().startsWith('wud.'));
        assert.deepStrictEqual(
            wudKeys,
            [],
            `Expected no wud.* labels on "${containerName}", found: ${wudKeys.join(', ')}`,
        );
    },
);

Then(
    /^the security trigger response status should be (\d+)$/,
    function thenSecurityTriggerStatus(expectedStatus) {
        assert.strictEqual(
            this.securityTriggerResponse.statusCode,
            Number(expectedStatus),
            `Expected status ${expectedStatus}, got ${this.securityTriggerResponse.statusCode}: ${this.securityTriggerResponse.text}`,
        );
    },
);

Then(
    /^the security trigger error message should contain (.+)$/,
    function thenSecurityTriggerErrorContains(expectedFragment) {
        const message = (this.securityTriggerResponse.json
            && this.securityTriggerResponse.json.message)
            || this.securityTriggerResponse.text;
        assert.ok(
            message.includes(expectedFragment),
            `Expected error message to contain "${expectedFragment}", got: ${message}`,
        );
    },
);

Then(
    /^the Docker container (\S+) should be running image (\S+)$/,
    (containerName, expectedImage) => {
        const inspect = runDocker([
            'inspect',
            '--format',
            '{{.Config.Image}}',
            containerName,
        ]);
        assert.strictEqual(
            inspect.stdout.trim(),
            expectedImage,
            `Expected container "${containerName}" to run "${expectedImage}", got "${inspect.stdout.trim()}"`,
        );
    },
);

Then(
    /^the security hook marker file (\S+) should not exist$/,
    (filename) => {
        const contents = readMarkerFile(filename);
        assert.strictEqual(
            contents,
            null,
            `Expected marker file "${filename}" NOT to exist, but found contents: ${contents}`,
        );
    },
);

Then(
    /^the security hook marker file (\S+) should contain (.+)$/,
    (filename, expectedContent) => {
        const contents = readMarkerFile(filename);
        assert.ok(
            contents !== null && contents.includes(expectedContent),
            `Expected marker file "${filename}" to contain "${expectedContent}", got: ${contents}`,
        );
    },
);
