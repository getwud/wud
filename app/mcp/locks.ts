/**
 * In-flight concurrency locks for mutating and resource-intensive MCP operations.
 * Acquires keys atomically (all-or-nothing) to prevent overlapping updates or
 * watch checks on the same targets.
 */
export class McpExecutionLocks {
    private readonly activeLocks = new Set<string>();

    /**
     * Atomically acquire all provided lock keys (deduplicated).
     * Returns `false` without acquiring any key if one or more keys are already held.
     */
    tryAcquire(keys: string[]): boolean {
        const uniqueKeys = [...new Set(keys)];
        for (const key of uniqueKeys) {
            if (this.activeLocks.has(key)) {
                return false;
            }
        }
        for (const key of uniqueKeys) {
            this.activeLocks.add(key);
        }
        return true;
    }

    /**
     * Release the provided lock keys.
     */
    release(keys: string[]): void {
        for (const key of new Set(keys)) {
            this.activeLocks.delete(key);
        }
    }

    /**
     * Check whether a specific lock key is currently held.
     */
    isLocked(key: string): boolean {
        return this.activeLocks.has(key);
    }

    /**
     * Acquire all keys atomically, execute `fn`, and release all keys in `finally`.
     */
    async withLocks<T>(
        keys: string[],
        fn: () => Promise<T>,
    ): Promise<{ acquired: true; value: T } | { acquired: false }> {
        const uniqueKeys = [...new Set(keys)];
        if (!this.tryAcquire(uniqueKeys)) {
            return { acquired: false };
        }
        try {
            const value = await fn();
            return { acquired: true, value };
        } finally {
            this.release(uniqueKeys);
        }
    }

    /**
     * Clear all locks (intended for unit tests).
     */
    clear(): void {
        this.activeLocks.clear();
    }
}

export const mcpLocks = new McpExecutionLocks();
