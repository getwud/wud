import { DatabaseSync } from 'node:sqlite';
import { migrations, runMigrations } from './migrations';

describe('SQLite DDL migrations', () => {
    test('applies all migrations cleanly including 0013_image_and_result_revision and is idempotent', () => {
        const sqlite = new DatabaseSync(':memory:');
        try {
            runMigrations(sqlite);

            const applied = sqlite
                .prepare('SELECT id, name FROM __wud_migrations ORDER BY id')
                .all() as { id: number; name: string }[];
            expect(applied.length).toBe(migrations.length);
            expect(applied[applied.length - 1]).toEqual({
                id: 13,
                name: '0013_image_and_result_revision',
            });

            const imageCols = sqlite
                .prepare('PRAGMA table_info(container_images)')
                .all() as { name: string }[];
            expect(imageCols.map((c) => c.name)).toContain('revision');

            const historyCols = sqlite
                .prepare('PRAGMA table_info(container_results_history)')
                .all() as { name: string }[];
            expect(historyCols.map((c) => c.name)).toContain('revision');

            // Re-running migrations should be a safe no-op
            expect(() => runMigrations(sqlite)).not.toThrow();
        } finally {
            sqlite.close();
        }
    });
});
