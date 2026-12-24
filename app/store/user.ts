import crypto from 'crypto';
import { and, eq, ne, sql } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import passJs from 'pass';
import { getDb } from './db';
import { users, sessions } from './db/schema';
import logger from '../log';

const log = logger.child({ component: 'store-user' });

export type UserRole = 'admin' | 'rw' | 'ro';
export type UserProvider = 'local' | 'oidc';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ItemsPerPageValue = 10 | 25 | 50 | 100 | -1;

export interface UserPreferences {
    theme?: ThemePreference;
    itemsPerPage?: ItemsPerPageValue;
    [key: string]: any;
}

export interface User {
    id: string;
    username: string;
    passwordHash?: string | null;
    provider: UserProvider;
    oidcIssuer?: string | null;
    oidcSubject?: string | null;
    role: UserRole;
    preferences?: UserPreferences | null;
    createdAt?: string | null;
    updatedAt?: string | null;
}

export type SafeUser = Omit<
    User,
    'passwordHash' | 'oidcIssuer' | 'oidcSubject'
>;

/**
 * Strip sensitive and internal identity fields from a user object before returning it via API.
 */
export function toSafeUser<T extends Partial<User>>(
    user: T,
): Omit<T, 'passwordHash' | 'oidcIssuer' | 'oidcSubject'> {
    const safeUser = { ...user };
    delete safeUser.passwordHash;
    delete safeUser.oidcIssuer;
    delete safeUser.oidcSubject;
    return safeUser;
}

function mapUserRow(result: typeof users.$inferSelect): User {
    return {
        id: result.id,
        username: result.username,
        passwordHash: result.passwordHash,
        provider: result.provider as UserProvider,
        oidcIssuer: result.oidcIssuer,
        oidcSubject: result.oidcSubject,
        role: result.role as UserRole,
        preferences: result.preferences as UserPreferences,
        createdAt: result.createdAt,
        updatedAt: result.updatedAt,
    };
}

/**
 * Hash plain text password using bcrypt.
 */
export async function hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, 10);
}

/**
 * Verify password against bcrypt or legacy htpasswd hash.
 */
export async function verifyPassword(
    password: string,
    hash: string,
): Promise<boolean> {
    if (!password || !hash) {
        return false;
    }
    // Check if hash is bcrypt
    if (
        hash.startsWith('$2a$') ||
        hash.startsWith('$2b$') ||
        hash.startsWith('$2y$')
    ) {
        return bcrypt.compare(password, hash);
    }
    // Fallback: Apache htpasswd style via pass library
    return new Promise((resolve) => {
        passJs.validate(password, hash, (err: any, success: boolean) => {
            if (err || !success) {
                resolve(false);
            } else {
                resolve(true);
            }
        });
    });
}

/**
 * Get user by id.
 */
export async function getUserById(id: string): Promise<User | undefined> {
    const db = getDb();
    const result = db.select().from(users).where(eq(users.id, id)).get();
    if (!result) {
        return undefined;
    }
    return mapUserRow(result);
}

/**
 * Get user by username.
 */
export async function getUserByUsername(
    username: string,
): Promise<User | undefined> {
    const db = getDb();
    const result = db
        .select()
        .from(users)
        .where(eq(users.username, username))
        .get();
    if (!result) {
        return undefined;
    }
    return mapUserRow(result);
}

/**
 * Get user by OIDC issuer and subject identity.
 */
export async function getUserByOidcIdentity(
    oidcIssuer: string,
    oidcSubject: string,
): Promise<User | undefined> {
    const db = getDb();
    const result = db
        .select()
        .from(users)
        .where(
            and(
                eq(users.oidcIssuer, oidcIssuer),
                eq(users.oidcSubject, oidcSubject),
            ),
        )
        .get();
    if (!result) {
        return undefined;
    }
    return mapUserRow(result);
}

/**
 * List all users (excluding password hash and internal OIDC identity fields).
 */
export async function listUsers(): Promise<SafeUser[]> {
    const db = getDb();
    const results = db.select().from(users).all();
    return results.map((u) => toSafeUser(mapUserRow(u)));
}

/**
 * Create a new user.
 */
export async function createUser(data: {
    username: string;
    password?: string;
    passwordHash?: string;
    role?: UserRole;
    provider?: UserProvider;
    oidcIssuer?: string | null;
    oidcSubject?: string | null;
    preferences?: UserPreferences;
}): Promise<User> {
    const db = getDb();
    const id = crypto.randomUUID();
    const role = data.role || 'ro';
    const provider = data.provider || 'local';
    let passwordHash = data.passwordHash || null;

    if (data.password && !passwordHash) {
        passwordHash = await hashPassword(data.password);
    }

    const newUser = {
        id,
        username: data.username,
        passwordHash,
        provider,
        oidcIssuer: data.oidcIssuer ?? null,
        oidcSubject: data.oidcSubject ?? null,
        role,
        preferences: data.preferences || { theme: 'light' },
    };

    db.insert(users).values(newUser).run();
    log.info(`Created user ${data.username} (${role}, ${provider})`);
    return (await getUserById(id))!;
}

/**
 * Update an existing user.
 */
export async function updateUser(
    id: string,
    data: {
        role?: UserRole;
        preferences?: UserPreferences;
        password?: string;
        passwordHash?: string;
        oidcIssuer?: string | null;
        oidcSubject?: string | null;
    },
): Promise<User> {
    const db = getDb();
    const updateValues: Record<string, any> = {
        updatedAt: sql`CURRENT_TIMESTAMP`,
    };

    if (data.role !== undefined) {
        updateValues.role = data.role;
    }
    if (data.preferences !== undefined) {
        updateValues.preferences = data.preferences;
    }
    if (data.password !== undefined) {
        updateValues.passwordHash = await hashPassword(data.password);
    } else if (data.passwordHash !== undefined) {
        updateValues.passwordHash = data.passwordHash;
    }
    if (data.oidcIssuer !== undefined) {
        updateValues.oidcIssuer = data.oidcIssuer;
    }
    if (data.oidcSubject !== undefined) {
        updateValues.oidcSubject = data.oidcSubject;
    }

    db.update(users).set(updateValues).where(eq(users.id, id)).run();
    log.info(`Updated user ${id}`);
    return (await getUserById(id))!;
}

/**
 * Delete all active sessions belonging to a user id, optionally preserving a specific session id.
 */
export async function deleteSessionsByUserId(
    userId: string,
    exceptSid?: string,
): Promise<number> {
    const db = getDb();
    const userMatchCondition = sql`json_valid(content) = 1 AND (
        json_extract(content, '$.passport.user.id') = ${userId}
        OR (
            json_valid(json_extract(content, '$.passport.user')) = 1
            AND json_extract(json_extract(content, '$.passport.user'), '$.id') = ${userId}
        )
    )`;

    const whereClause =
        exceptSid && exceptSid.length > 0
            ? and(userMatchCondition, ne(sessions.sid, exceptSid))
            : userMatchCondition;

    const result = db.delete(sessions).where(whereClause).run();
    return result.changes ?? 0;
}

/**
 * Delete a user by id.
 */
export async function deleteUser(id: string): Promise<void> {
    const db = getDb();
    await deleteSessionsByUserId(id);
    db.delete(users).where(eq(users.id, id)).run();
    log.info(`Deleted user ${id}`);
}

/**
 * Count total number of users.
 */
export async function countUsers(): Promise<number> {
    const db = getDb();
    const count = db
        .select({ count: sql<number>`count(*)` })
        .from(users)
        .get();
    return count ? Number(count.count) : 0;
}

/**
 * Count number of admin users.
 */
export async function countAdminUsers(): Promise<number> {
    const db = getDb();
    const count = db
        .select({ count: sql<number>`count(*)` })
        .from(users)
        .where(eq(users.role, 'admin'))
        .get();
    return count ? Number(count.count) : 0;
}

/**
 * Count number of local users.
 */
export async function countLocalUsers(): Promise<number> {
    const db = getDb();
    const count = db
        .select({ count: sql<number>`count(*)` })
        .from(users)
        .where(eq(users.provider, 'local'))
        .get();
    return count ? Number(count.count) : 0;
}
