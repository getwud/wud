import Database from 'better-sqlite3';
import logger from '../../log';

const log = logger.child({ component: 'store-migrations' });

export interface Migration {
    id: number;
    name: string;
    sql: string[];
}

export const migrations: Migration[] = [
    {
        id: 0,
        name: '0000_initial',
        sql: [
            `CREATE TABLE IF NOT EXISTS app_info (
                id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                name TEXT DEFAULT 'wud' NOT NULL,
                version TEXT NOT NULL,
                updated_at TEXT DEFAULT (CURRENT_TIMESTAMP)
            );`,
            `CREATE TABLE IF NOT EXISTS containers (
                id TEXT PRIMARY KEY NOT NULL,
                name TEXT NOT NULL,
                display_name TEXT NOT NULL,
                display_icon TEXT DEFAULT 'mdi:docker' NOT NULL,
                status TEXT DEFAULT 'unknown' NOT NULL,
                watcher TEXT NOT NULL,
                include_tags TEXT,
                exclude_tags TEXT,
                transform_tags TEXT,
                link_template TEXT,
                link TEXT,
                trigger_include TEXT,
                trigger_exclude TEXT,
                labels TEXT,
                created_at TEXT DEFAULT (CURRENT_TIMESTAMP),
                updated_at TEXT DEFAULT (CURRENT_TIMESTAMP)
            );`,
            `CREATE TABLE IF NOT EXISTS container_images (
                container_id TEXT PRIMARY KEY NOT NULL,
                image_id TEXT NOT NULL,
                registry_name TEXT NOT NULL,
                registry_url TEXT NOT NULL,
                name TEXT NOT NULL,
                tag_value TEXT NOT NULL,
                tag_semver INTEGER DEFAULT 0 NOT NULL,
                digest_watch INTEGER DEFAULT 0 NOT NULL,
                digest_value TEXT,
                digest_repo TEXT,
                architecture TEXT NOT NULL,
                os TEXT NOT NULL,
                variant TEXT,
                created TEXT,
                FOREIGN KEY (container_id) REFERENCES containers(id) ON UPDATE NO ACTION ON DELETE CASCADE
            );`,
            `CREATE TABLE IF NOT EXISTS container_results_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                container_id TEXT NOT NULL,
                tag TEXT,
                digest TEXT,
                created TEXT,
                link TEXT,
                update_available INTEGER DEFAULT 0 NOT NULL,
                update_kind TEXT,
                local_value TEXT,
                remote_value TEXT,
                semver_diff TEXT,
                error_message TEXT,
                checked_at TEXT DEFAULT (CURRENT_TIMESTAMP),
                FOREIGN KEY (container_id) REFERENCES containers(id) ON UPDATE NO ACTION ON DELETE CASCADE
            );`,
            `CREATE INDEX IF NOT EXISTS idx_results_history_container ON container_results_history (container_id);`,
            `CREATE INDEX IF NOT EXISTS idx_results_history_checked_at ON container_results_history (checked_at);`,
            `CREATE TABLE IF NOT EXISTS sessions (
                sid TEXT PRIMARY KEY NOT NULL,
                content TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                expires_at INTEGER
            );`,
            `CREATE TABLE IF NOT EXISTS wud_configurations (
                id TEXT PRIMARY KEY NOT NULL,
                type TEXT NOT NULL,
                name TEXT NOT NULL,
                config TEXT NOT NULL,
                enabled INTEGER DEFAULT 1 NOT NULL,
                created_at TEXT DEFAULT (CURRENT_TIMESTAMP),
                updated_at TEXT DEFAULT (CURRENT_TIMESTAMP)
            );`,
        ],
    },
    {
        id: 1,
        name: '0001_users_and_tokens',
        sql: [
            `CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY NOT NULL,
                username TEXT NOT NULL UNIQUE,
                password_hash TEXT,
                provider TEXT DEFAULT 'local' NOT NULL,
                role TEXT DEFAULT 'ro' NOT NULL,
                preferences TEXT,
                created_at TEXT DEFAULT (CURRENT_TIMESTAMP),
                updated_at TEXT DEFAULT (CURRENT_TIMESTAMP)
            );`,
            `CREATE TABLE IF NOT EXISTS api_tokens (
                id TEXT PRIMARY KEY NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                scopes TEXT NOT NULL,
                expires_at INTEGER,
                created_at TEXT DEFAULT (CURRENT_TIMESTAMP),
                last_used_at TEXT,
                FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE NO ACTION ON DELETE CASCADE
            );`,
            `CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens (user_id);`,
            `CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens (token_hash);`,
        ],
    },
    {
        id: 2,
        name: '0002_container_stack',
        sql: [
            `ALTER TABLE containers ADD COLUMN stack TEXT;`,
            `CREATE INDEX IF NOT EXISTS idx_containers_stack ON containers (stack);`,
        ],
    },
    {
        id: 3,
        name: '0003_container_snooze',
        sql: [
            `ALTER TABLE containers ADD COLUMN snoozed_version TEXT;`,
            `ALTER TABLE containers ADD COLUMN snoozed_until INTEGER;`,
        ],
    },
    {
        id: 4,
        name: '0004_container_delay',
        sql: [`ALTER TABLE containers ADD COLUMN delay TEXT;`],
    },
    {
        id: 5,
        name: '0005_image_and_result_version',
        sql: [
            `ALTER TABLE container_images ADD COLUMN version TEXT;`,
            `ALTER TABLE container_results_history ADD COLUMN version TEXT;`,
        ],
    },
    {
        id: 6,
        name: '0006_result_candidates',
        sql: [
            `ALTER TABLE container_results_history ADD COLUMN candidates TEXT;`,
        ],
    },
    {
        id: 7,
        name: '0007_image_upstream',
        sql: [`ALTER TABLE container_images ADD COLUMN upstream TEXT;`],
    },
    {
        id: 8,
        name: '0008_user_oidc_identity',
        sql: [
            `ALTER TABLE users ADD COLUMN oidc_issuer TEXT;`,
            `ALTER TABLE users ADD COLUMN oidc_subject TEXT;`,
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_oidc_identity ON users (oidc_issuer, oidc_subject) WHERE oidc_issuer IS NOT NULL AND oidc_subject IS NOT NULL;`,
        ],
    },
    {
        id: 9,
        name: '0009_result_preloaded',
        sql: [
            `ALTER TABLE container_results_history ADD COLUMN preloaded INTEGER;`,
        ],
    },
    {
        id: 10,
        name: '0010_cooldown_from_detection',
        sql: [
            `ALTER TABLE containers ADD COLUMN delay_from TEXT;`,
            `ALTER TABLE container_results_history ADD COLUMN detected_at TEXT;`,
            `UPDATE container_results_history SET detected_at = strftime('%Y-%m-%dT%H:%M:%fZ', checked_at) WHERE detected_at IS NULL AND checked_at IS NOT NULL;`,
        ],
    },
    {
        id: 11,
        name: '0011_container_delay_semver',
        sql: [
            `ALTER TABLE containers ADD COLUMN delay_patch TEXT;`,
            `ALTER TABLE containers ADD COLUMN delay_minor TEXT;`,
            `ALTER TABLE containers ADD COLUMN delay_major TEXT;`,
        ],
    },
    {
        id: 12,
        name: '0012_container_delay_strategy',
        sql: [`ALTER TABLE containers ADD COLUMN delay_strategy TEXT;`],
    },
    {
        id: 13,
        name: '0013_image_and_result_revision',
        sql: [
            `ALTER TABLE container_images ADD COLUMN revision TEXT;`,
            `ALTER TABLE container_results_history ADD COLUMN revision TEXT;`,
        ],
    },
    {
        id: 14,
        name: '0014_candidate_detections',
        sql: [
            `CREATE TABLE IF NOT EXISTS candidate_detections (
                registry_url TEXT NOT NULL,
                image_name TEXT NOT NULL,
                tag TEXT NOT NULL,
                digest TEXT NOT NULL,
                detected_at TEXT NOT NULL,
                last_seen_at TEXT NOT NULL,
                PRIMARY KEY (registry_url, image_name, tag, digest)
            );`,
        ],
    },
];

export function runMigrations(sqlite: Database.Database) {
    sqlite.exec(`
        CREATE TABLE IF NOT EXISTS __wud_migrations (
            id INTEGER PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            applied_at TEXT DEFAULT (CURRENT_TIMESTAMP) NOT NULL
        );
    `);

    const appliedRows = sqlite
        .prepare('SELECT id FROM __wud_migrations')
        .all() as { id: number }[];
    const appliedIds = new Set(appliedRows.map((row) => row.id));

    for (const migration of migrations) {
        if (!appliedIds.has(migration.id)) {
            log.info(
                `Applying DDL migration ${migration.id} (${migration.name})`,
            );
            sqlite.transaction(() => {
                for (const query of migration.sql) {
                    sqlite.exec(query);
                }
                sqlite
                    .prepare(
                        'INSERT INTO __wud_migrations (id, name) VALUES (?, ?)',
                    )
                    .run(migration.id, migration.name);
            })();
        }
    }
}
