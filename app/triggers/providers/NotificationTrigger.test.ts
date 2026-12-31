import NotificationTrigger, {
    type NotificationPayload,
} from './NotificationTrigger';
import { type RollbackReport } from './Trigger';
import { type Container } from '../../model/container';

class TestNotificationTrigger extends NotificationTrigger {
    public sentPayloads: NotificationPayload[] = [];

    protected async sendNotification(
        payload: NotificationPayload,
    ): Promise<NotificationPayload> {
        this.sentPayloads.push(payload);
        return payload;
    }

    public exposeResolveTitle(rawTitle: string): string {
        return this.resolveTitle(rawTitle);
    }

    public exposeFormatTitleAndBody(title: string, body: string): string {
        return this.formatTitleAndBody(title, body);
    }
}

class CustomFormatNotificationTrigger extends TestNotificationTrigger {
    protected formatTitleAndBody(title: string, body: string): string {
        return title ? `### ${title}\n${body}` : body;
    }
}

function makeContainer(name = 'nginx'): Container {
    return {
        id: `${name}-id`,
        name,
        watcher: 'local',
        updateKind: {
            kind: 'tag',
            localValue: '1.0.0',
            remoteValue: '2.0.0',
            semverDiff: 'major',
        },
        result: {
            tag: '2.0.0',
        },
    } as unknown as Container;
}

function makeRollbackReport(): RollbackReport {
    return {
        scope: 'container',
        container: makeContainer('web'),
        oldImageRef: 'test/web:1.0.0',
        newImageRef: 'test/web:2.0.0',
        reason: 'unhealthy',
        status: 'succeeded',
    };
}

describe('NotificationTrigger', () => {
    let trigger: TestNotificationTrigger;

    beforeEach(() => {
        trigger = new TestNotificationTrigger();
        trigger.configuration = trigger.validateConfiguration({});
    });

    test('supportsRollbackNotifications and supportsBatch return true', () => {
        expect(trigger.supportsRollbackNotifications()).toBe(true);
        expect(trigger.supportsBatch()).toBe(true);
    });

    test('resolveTitle returns rawTitle by default and empty string when disabletitle is true', () => {
        expect(trigger.exposeResolveTitle('Hello')).toBe('Hello');

        trigger.configuration.disabletitle = true;
        expect(trigger.exposeResolveTitle('Hello')).toBe('');
    });

    test('formatTitleAndBody combines title and body or returns body alone', () => {
        expect(trigger.exposeFormatTitleAndBody('Title', 'Body')).toBe(
            'Title\n\nBody',
        );
        expect(trigger.exposeFormatTitleAndBody('', 'Body')).toBe('Body');
    });

    test('trigger builds simple NotificationPayload and delegates to sendNotification', async () => {
        const container = makeContainer('nginx');
        const result = await trigger.trigger(container);

        expect(trigger.sentPayloads).toHaveLength(1);
        const payload = trigger.sentPayloads[0];
        expect(result).toBe(payload);
        expect(payload.mode).toBe('simple');
        expect(payload.title).toBe('New tag found for container nginx');
        expect(payload.body).toBe(
            'Container nginx running with tag 1.0.0 can be updated to tag 2.0.0',
        );
        expect(payload.text).toBe(`${payload.title}\n\n${payload.body}`);
        expect(payload.container).toBe(container);
        expect(payload.containers).toBeUndefined();
        expect(payload.rollbackReport).toBeUndefined();
    });

    test('trigger respects disabletitle and skips renderSimpleTitle', async () => {
        trigger.configuration.disabletitle = true;
        const renderTitleSpy = jest.spyOn(trigger, 'renderSimpleTitle');
        const container = makeContainer('nginx');

        await trigger.trigger(container);

        expect(renderTitleSpy).not.toHaveBeenCalled();
        const payload = trigger.sentPayloads[0];
        expect(payload.title).toBe('');
        expect(payload.text).toBe(payload.body);
    });

    test('triggerBatch builds batch NotificationPayload and delegates to sendNotification', async () => {
        const containers = [makeContainer('app1'), makeContainer('app2')];
        await trigger.triggerBatch(containers);

        expect(trigger.sentPayloads).toHaveLength(1);
        const payload = trigger.sentPayloads[0];
        expect(payload.mode).toBe('batch');
        expect(payload.title).toBe('2 updates available');
        expect(payload.body).toContain('app1');
        expect(payload.body).toContain('app2');
        expect(payload.text).toBe(`${payload.title}\n\n${payload.body}`);
        expect(payload.containers).toBe(containers);
        expect(payload.container).toBeUndefined();
    });

    test('triggerBatch respects disabletitle and skips renderBatchTitle', async () => {
        trigger.configuration.disabletitle = true;
        const renderBatchTitleSpy = jest.spyOn(trigger, 'renderBatchTitle');
        const containers = [makeContainer('app1')];

        await trigger.triggerBatch(containers);

        expect(renderBatchTitleSpy).not.toHaveBeenCalled();
        const payload = trigger.sentPayloads[0];
        expect(payload.title).toBe('');
        expect(payload.text).toBe(payload.body);
    });

    test('triggerRollback builds rollback NotificationPayload and delegates to sendNotification', async () => {
        const report = makeRollbackReport();
        await trigger.triggerRollback(report);

        expect(trigger.sentPayloads).toHaveLength(1);
        const payload = trigger.sentPayloads[0];
        expect(payload.mode).toBe('rollback');
        expect(payload.title).toBe('Rollback of web (unhealthy)');
        expect(payload.body).toContain('Container web was rolled back');
        expect(payload.text).toBe(`${payload.title}\n\n${payload.body}`);
        expect(payload.rollbackReport).toBe(report);
    });

    test('triggerRollback respects disabletitle and skips renderRollbackTitle', async () => {
        trigger.configuration.disabletitle = true;
        const renderRollbackTitleSpy = jest.spyOn(
            trigger,
            'renderRollbackTitle',
        );
        const report = makeRollbackReport();

        await trigger.triggerRollback(report);

        expect(renderRollbackTitleSpy).not.toHaveBeenCalled();
        const payload = trigger.sentPayloads[0];
        expect(payload.title).toBe('');
        expect(payload.text).toBe(payload.body);
    });

    test('composeMessage and composeBatchMessage return formatted text', () => {
        const container = makeContainer('redis');
        expect(trigger.composeMessage(container)).toBe(
            'New tag found for container redis\n\nContainer redis running with tag 1.0.0 can be updated to tag 2.0.0',
        );
        expect(trigger.composeBatchMessage([container])).toContain(
            '1 updates available\n\n- Container redis',
        );

        trigger.configuration.disabletitle = true;
        expect(trigger.composeMessage(container)).toBe(
            'Container redis running with tag 1.0.0 can be updated to tag 2.0.0',
        );
        expect(trigger.composeBatchMessage([container])).not.toContain(
            '1 updates available',
        );
    });

    test('subclass formatTitleAndBody override applies across all modes', async () => {
        const custom = new CustomFormatNotificationTrigger();
        custom.configuration = custom.validateConfiguration({});

        await custom.trigger(makeContainer('api'));
        await custom.triggerBatch([makeContainer('api')]);
        await custom.triggerRollback(makeRollbackReport());

        expect(custom.sentPayloads[0].text).toMatch(
            /^### New tag found for container api\n/,
        );
        expect(custom.sentPayloads[1].text).toMatch(
            /^### 1 updates available\n/,
        );
        expect(custom.sentPayloads[2].text).toMatch(
            /^### Rollback of web \(unhealthy\)\n/,
        );
    });
});
