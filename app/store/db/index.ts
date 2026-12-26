import { DatabaseSync } from 'node:sqlite';
import { drizzle, NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import { runMigrations } from './migrations';
import logger from '../../log';

const log = logger.child({ component: 'store-db' });

let sqliteInstance: DatabaseSync | undefined;
let dbInstance: NodeSQLiteDatabase | undefined;

export function initDatabase(dbFilePath: string) {
    log.info(`Initializing SQLite database at ${dbFilePath}`);
    sqliteInstance = new DatabaseSync(dbFilePath);

    // Optimize performance and enforce integrity
    sqliteInstance.exec('PRAGMA journal_mode = WAL');
    sqliteInstance.exec('PRAGMA foreign_keys = ON');

    // Run pending DDL schema migrations
    runMigrations(sqliteInstance);

    dbInstance = drizzle({ client: sqliteInstance });
    return { sqlite: sqliteInstance, db: dbInstance };
}

export function getDb(): NodeSQLiteDatabase {
    if (!dbInstance) {
        throw new Error(
            'Database is not initialized. Call initDatabase first.',
        );
    }
    return dbInstance;
}

export function getSqlite(): DatabaseSync {
    if (!sqliteInstance) {
        throw new Error('SQLite is not initialized. Call initDatabase first.');
    }
    return sqliteInstance;
}

export function closeDatabase() {
    if (sqliteInstance) {
        log.info('Closing SQLite database connection');
        sqliteInstance.close();
        sqliteInstance = undefined;
        dbInstance = undefined;
    }
}
