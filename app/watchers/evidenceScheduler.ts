import type { Container } from '../model/container';

const MIN_JOB_INTERVAL = 60000;

/**
 * One optional evidence job across both providers.
 *
 * Never queues or blocks ordinary monitoring.
 * Acquired synchronously before starting a job and
 * released in its finally handler.
 */
export class EvidenceJobGate {
    private busy = false;
    private nextJob = 0;

    canStart(now: number): boolean {
        return !this.busy && now >= this.nextJob;
    }

    start(now: number): () => void {
        if (!this.canStart(now)) {
            throw new Error('Optional evidence job already deferred');
        }

        this.busy = true;
        this.nextJob = now + MIN_JOB_INTERVAL;

        let released = false;

        return () => {
            if (released) return;

            released = true;
            this.busy = false;
        };
    }
}

export const sharedEvidenceJobGate = new EvidenceJobGate();

type Schedule = (container: Container | undefined) => boolean;

/**
 * Both providers observe every eligible watcher report.
 * Alternate starting priority after a successful dispatch.
 * Each provider retains its own bounded pending queue.
 */
export class EvidenceScheduler {
    private classificationFirst = false;

    constructor(
        private readonly version: Schedule,
        private readonly classification: Schedule,
    ) {}

    observe(container: Container | undefined): void {
        if (!container) return;

        const first = this.classificationFirst
            ? this.classification
            : this.version;

        const second = this.classificationFirst
            ? this.version
            : this.classification;

        const firstStarted = first(container);
        const secondStarted = second(container);

        if (firstStarted) {
            this.classificationFirst = first === this.version;
        } else if (secondStarted) {
            this.classificationFirst = second === this.version;
        }
    }
}
