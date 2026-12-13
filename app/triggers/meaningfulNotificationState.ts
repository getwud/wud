import { createHash, randomUUID } from 'node:crypto';
import {
    closeSync,
    constants,
    fsyncSync,
    fstatSync,
    openSync,
    readSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { getStoreConfiguration } from '../configuration';
import type { NotificationStateEntry } from './meaningfulNotifications';

const MAX_BYTES = 512 * 1024;

interface Destination {
    id: string;
    url: string;
    topic: string;
}

export interface NotificationStateStorage {
    load: () => unknown;
    save: (entries: NotificationStateEntry[]) => void;
}

function hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

/**
 * Optional state alongside WUD's existing database.
 * No image payloads or destination credentials are
 * persisted in plaintext.
 */
export function openMeaningfulNotificationState(
    destination: Destination,
    directory?: string,
): NotificationStateStorage {
    const configuration: unknown =
        directory === undefined ? getStoreConfiguration() : undefined;

    const configuredPath =
        configuration !== null &&
        typeof configuration === 'object' &&
        'path' in configuration
            ? configuration.path
            : undefined;

    const root =
        directory ??
        (typeof configuredPath === 'string' && configuredPath.length > 0
            ? configuredPath
            : '/store');

    const file = join(
        root,
        `meaningful-notifications-${hash(destination.id)}.json`,
    );

    const fingerprint = hash(
        JSON.stringify([destination.id, destination.url, destination.topic]),
    );

    let previous: string | undefined;

    return {
        load() {
            let descriptor: number;

            try {
                descriptor = openSync(
                    file,
                    constants.O_RDONLY |
                        constants.O_NOFOLLOW |
                        constants.O_NONBLOCK,
                );
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                    return [];
                }

                throw error;
            }

            let raw: string;

            try {
                const stat = fstatSync(descriptor);

                if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_BYTES) {
                    throw new Error('Invalid notification state file size');
                }

                const content = Buffer.alloc(stat.size + 1);

                let total = 0;

                while (total < content.length) {
                    const count = readSync(
                        descriptor,
                        content,
                        total,
                        content.length - total,
                        null,
                    );

                    if (count === 0) break;

                    total += count;
                }

                if (total !== stat.size) {
                    throw new Error('Notification state changed during read');
                }

                raw = new TextDecoder('utf-8', {
                    fatal: true,
                }).decode(content.subarray(0, total));
            } finally {
                closeSync(descriptor);
            }

            const document = JSON.parse(raw);

            if (
                document?.version !== 1 ||
                !Array.isArray(document.entries) ||
                document.entries.length > 128
            ) {
                throw new Error('Unsupported notification state format');
            }

            if (document.destination !== fingerprint) {
                return [];
            }

            previous = raw;

            return document.entries;
        },

        save(entries) {
            const raw = JSON.stringify({
                version: 1,
                destination: fingerprint,
                entries,
            });

            if (entries.length > 128 || Buffer.byteLength(raw) > MAX_BYTES) {
                throw new Error('Notification state exceeds limit');
            }

            if (raw === previous) return;

            const temporary = `${file}.${randomUUID()}.tmp`;

            try {
                const descriptor = openSync(temporary, 'wx', 0o600);

                try {
                    writeFileSync(descriptor, raw, 'utf8');

                    fsyncSync(descriptor);
                } finally {
                    closeSync(descriptor);
                }

                renameSync(temporary, file);

                const directoryDescriptor = openSync(
                    root,
                    constants.O_RDONLY | constants.O_DIRECTORY,
                );

                try {
                    fsyncSync(directoryDescriptor);
                } finally {
                    closeSync(directoryDescriptor);
                }

                previous = raw;
            } catch (writeError) {
                try {
                    unlinkSync(temporary);
                } catch (cleanupError) {
                    if (
                        (cleanupError as NodeJS.ErrnoException).code !==
                        'ENOENT'
                    ) {
                        throw new AggregateError(
                            [writeError, cleanupError],
                            'Notification state write and cleanup failed',
                            { cause: cleanupError },
                        );
                    }
                }

                throw writeError;
            }
        },
    };
}
