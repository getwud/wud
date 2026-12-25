import { McpExecutionLocks, mcpLocks } from './locks';

describe('McpExecutionLocks', () => {
    afterEach(() => {
        mcpLocks.clear();
    });

    test('tryAcquire acquires deduplicated keys atomically and prevents partial acquisition', () => {
        const locks = new McpExecutionLocks();

        expect(locks.tryAcquire(['a', 'b', 'a'])).toBe(true);
        expect(locks.isLocked('a')).toBe(true);
        expect(locks.isLocked('b')).toBe(true);

        // 'c' must NOT be acquired because 'b' is already held
        expect(locks.tryAcquire(['c', 'b'])).toBe(false);
        expect(locks.isLocked('c')).toBe(false);

        locks.release(['a', 'b']);
        expect(locks.isLocked('a')).toBe(false);
        expect(locks.isLocked('b')).toBe(false);
        expect(locks.tryAcquire(['c', 'b'])).toBe(true);
    });

    test('withLocks executes callback, returns value, and releases keys in finally', async () => {
        const locks = new McpExecutionLocks();

        const res = await locks.withLocks(['k1', 'k2'], async () => {
            expect(locks.isLocked('k1')).toBe(true);
            expect(locks.isLocked('k2')).toBe(true);
            return 42;
        });

        expect(res).toEqual({ acquired: true, value: 42 });
        expect(locks.isLocked('k1')).toBe(false);
        expect(locks.isLocked('k2')).toBe(false);
    });

    test('withLocks returns { acquired: false } when any key is held', async () => {
        const locks = new McpExecutionLocks();
        locks.tryAcquire(['k1']);
        const fn = jest.fn();

        const res = await locks.withLocks(['k1', 'k2'], fn);
        expect(res).toEqual({ acquired: false });
        expect(fn).not.toHaveBeenCalled();
        expect(locks.isLocked('k2')).toBe(false);
    });

    test('withLocks releases locks even when callback throws', async () => {
        const locks = new McpExecutionLocks();

        await expect(
            locks.withLocks(['k1'], async () => {
                throw new Error('operation failed');
            }),
        ).rejects.toThrow('operation failed');

        expect(locks.isLocked('k1')).toBe(false);
    });

    test('singleton mcpLocks clear resets all locks', () => {
        expect(mcpLocks.tryAcquire(['singleton-key'])).toBe(true);
        mcpLocks.clear();
        expect(mcpLocks.isLocked('singleton-key')).toBe(false);
    });
});
