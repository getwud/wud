import Command from './command/Command';
import Docker from './docker/Docker';
import Dockercompose from './dockercompose/Dockercompose';
import Http from './http/Http';
import Apprise from './apprise/Apprise';
import Gotify from './gotify/Gotify';
import Ntfy from './ntfy/Ntfy';
import Bark from './bark/Bark';
import Matrix from './matrix/Matrix';
import Rocketchat from './rocketchat/Rocketchat';
import Signal from './signal/Signal';
import Whatsapp from './whatsapp/Whatsapp';
import Zulip from './zulip/Zulip';
import Prowl from './prowl/Prowl';
import Githubactions from './githubactions/Githubactions';
import Gitlabci from './gitlabci/Gitlabci';
import Mqtt from './mqtt/Mqtt';
import Nats from './nats/Nats';
import Kafka from './kafka/Kafka';
import NomadTrigger from './nomad/Nomad';
import NomadWatcher from '../../watchers/providers/nomad/Nomad';

describe('Trigger & Watcher Secret/URL Masking', () => {
    test('Command masks cmd', () => {
        const trigger = new Command();
        trigger.configuration = {
            cmd: 'deploy.sh --token=supersecret',
            shell: '/bin/sh',
        };
        const masked = trigger.maskConfiguration();
        expect(masked.cmd).not.toContain('supersecret');
        expect(masked.cmd).toBe(Command.mask('deploy.sh --token=supersecret'));
    });

    test('Docker masks hook commands while preserving non-command fields', () => {
        const trigger = new Docker();
        trigger.configuration = {
            prune: true,
            hooks: [
                {
                    type: 'exec',
                    phase: 'pre',
                    command: 'curl -H "X-Key: secret123" https://internal/hook',
                    target: 'self',
                },
                {
                    type: 'trigger',
                    phase: 'post',
                    trigger: 'slack.notify',
                },
            ],
        };
        const masked = trigger.maskConfiguration();
        expect(masked.hooks[0].command).not.toContain('secret123');
        expect(masked.hooks[0].command).toBe(
            Docker.mask('curl -H "X-Key: secret123" https://internal/hook'),
        );
        expect(masked.hooks[0].phase).toBe('pre');
        expect(masked.hooks[1]).toEqual({
            type: 'trigger',
            phase: 'post',
            trigger: 'slack.notify',
        });
    });

    test('Dockercompose inherits hook command masking from Docker', () => {
        const trigger = new Dockercompose();
        trigger.configuration = {
            hooks: [
                {
                    type: 'exec',
                    phase: 'post',
                    command: 'backup.sh --pass=topsecret',
                },
            ],
        };
        const masked = trigger.maskConfiguration();
        expect(masked.hooks[0].command).not.toContain('topsecret');
        expect(masked.hooks[0].command).toBe(
            Dockercompose.mask('backup.sh --pass=topsecret'),
        );
    });

    test('Http and Apprise mask password, path, and query in url', () => {
        const http = new Http();
        http.configuration = {
            url: 'https://user:pass@hooks.example.com/v1/secret-hook?key=123',
        };
        expect(http.maskConfiguration().url).toBe(
            'https://user:******@hooks.example.com/***?***',
        );

        const apprise = new Apprise();
        apprise.configuration = {
            url: 'https://user:pass@apprise.local/notify/secret?tag=prod',
            urls: 'discord://id/token',
        };
        expect(apprise.maskConfiguration().url).toBe(
            'https://user:******@apprise.local/***?***',
        );
    });

    test.each([
        ['Gotify', () => new Gotify(), { token: 'tok123' }],
        ['Ntfy', () => new Ntfy(), { topic: 'wud' }],
        ['Bark', () => new Bark(), { devicekey: 'devkey123' }],
        ['Matrix', () => new Matrix(), { accesstoken: 'mat123' }],
        [
            'Rocketchat',
            () => new Rocketchat(),
            { auth: { token: 'rtok' }, user: { id: 'uid1' } },
        ],
        [
            'Signal',
            () => new Signal(),
            { number: '+123456', recipients: '+654321' },
        ],
        [
            'Whatsapp',
            () => new Whatsapp(),
            { phonenumberid: '1234', token: 'wtok', recipient: '5678' },
        ],
        ['Zulip', () => new Zulip(), { apikey: 'zkey123' }],
        ['Prowl', () => new Prowl(), { apikey: 'pkey123' }],
        ['Githubactions', () => new Githubactions(), { token: 'ghp_secret' }],
        ['Gitlabci', () => new Gitlabci(), { token: 'glpat_secret' }],
        ['Mqtt', () => new Mqtt(), { topic: 'wud', password: 'mpass' }],
    ])(
        '%s masks embedded password and query in url',
        (_name, factory, base) => {
            const trigger = factory();
            const scheme = _name === 'Mqtt' ? 'mqtt' : 'https';
            trigger.configuration = {
                ...base,
                url: `${scheme}://user:mysecret@service.local:8443/api?token=leakme`,
            } as any;
            const masked = trigger.maskConfiguration();
            expect(masked.url).toBe(
                `${scheme}://user:******@service.local:8443/api?***`,
            );
            expect(JSON.stringify(masked)).not.toContain('mysecret');
            expect(JSON.stringify(masked)).not.toContain('leakme');
        },
    );

    test('Nats masks credentials and tokens in servers list', () => {
        const trigger = new Nats();
        trigger.configuration = {
            servers:
                'nats://mysecret-token@nats1.local:4222, nats://user:pass123@nats2.local:4222?token=q',
        };
        const masked = trigger.maskConfiguration();
        expect(masked.servers).toBe(
            'nats://******@nats1.local:4222, nats://user:******@nats2.local:4222?***',
        );
    });

    test('Kafka masks credentials in brokers list', () => {
        const trigger = new Kafka();
        trigger.configuration = {
            brokers: 'user:pass123@kafka1:9092, kafka2:9092',
        };
        const masked = trigger.maskConfiguration();
        expect(masked.brokers).toBe('user:******@kafka1:9092, kafka2:9092');
    });

    test('Nomad trigger and watcher mask credentials and query in address', () => {
        const trigger = new NomadTrigger();
        const maskedTrigger = trigger.maskConfiguration({
            address: 'https://user:secret@nomad.local:4646?token=abc',
            token: 'nomad-token',
        });
        expect(maskedTrigger.address).toBe(
            'https://user:******@nomad.local:4646?***',
        );
        expect(maskedTrigger.token).toBe('n*********n');

        const watcher = new NomadWatcher();
        const maskedWatcher = watcher.maskConfiguration({
            address: 'https://user:secret@nomad.local:4646?token=abc',
            token: 'nomad-token',
        });
        expect(maskedWatcher.address).toBe(
            'https://user:******@nomad.local:4646?***',
        );
        expect(maskedWatcher.token).toBe('n*********n');
    });
});
