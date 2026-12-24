/**
 * Creates a debounced version of a function that delays invoking `fn` until
 * `waitMs` milliseconds have elapsed since the last call.
 */
export default function debounce<TArgs extends unknown[]>(
    fn: (...args: TArgs) => unknown,
    waitMs: number,
): (...args: TArgs) => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return (...args: TArgs): void => {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
        timer = setTimeout(() => {
            timer = undefined;
            fn(...args);
        }, waitMs);
    };
}
