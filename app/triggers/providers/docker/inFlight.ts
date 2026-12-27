export interface InFlightOperation {
    done(): void;
    waitForOthers(): Promise<void>;
}

const running = new Set<Promise<void>>();

export function startOperation(): InFlightOperation {
    let finish: () => void = () => {};
    const work = new Promise<void>((resolve) => {
        finish = resolve;
    });
    running.add(work);
    const done = () => {
        running.delete(work);
        finish();
    };
    return {
        done,
        async waitForOthers() {
            done();
            while (running.size > 0) {
                await Promise.all(running);
            }
        },
    };
}
