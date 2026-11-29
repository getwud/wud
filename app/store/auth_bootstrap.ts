import {
    getAuthenticationConfigurations,
    wudEnvVars,
    get,
} from '../configuration';
import {
    countAdminUsers,
    getUserByUsername,
    createUser,
    updateUser,
    deleteSessionsByUserId,
    verifyPassword,
} from './user';
import logger from '../log';

const log = logger.child({ component: 'auth-bootstrap' });

async function bootstrapLocalAdmin(
    username: string,
    password: string | undefined,
    hash: string | undefined,
    sourceLabel: string,
): Promise<void> {
    const existing = await getUserByUsername(username);
    if (!existing) {
        log.info(
            `Bootstrapping administrator user '${username}' from ${sourceLabel}`,
        );
        await createUser({
            username,
            password,
            passwordHash: hash,
            role: 'admin',
            provider: 'local',
        });
        return;
    }

    if (existing.provider !== 'local') {
        const errorMessage = `Cannot bootstrap local administrator '${username}': username is already occupied by a '${existing.provider}' account`;
        log.error(errorMessage);
        throw new Error(errorMessage);
    }

    const credentialChanged = password
        ? !(existing.passwordHash
              ? await verifyPassword(password, existing.passwordHash)
              : false)
        : existing.passwordHash !== hash;
    const roleChanged = existing.role !== 'admin';

    if (!credentialChanged && !roleChanged) {
        log.debug(
            `Bootstrap administrator '${username}' is already up to date`,
        );
        return;
    }

    const updateData: {
        role?: 'admin';
        password?: string;
        passwordHash?: string;
    } = {};
    if (roleChanged) {
        updateData.role = 'admin';
    }
    if (credentialChanged) {
        if (password) {
            updateData.password = password;
        } else if (hash) {
            updateData.passwordHash = hash;
        }
    }

    log.info(
        `Ensuring administrator role and updating credentials for '${username}'`,
    );
    await updateUser(existing.id, updateData);

    if (credentialChanged) {
        const revokedCount = await deleteSessionsByUserId(existing.id);
        log.info(
            `Invalidated ${revokedCount} active session(s) for '${username}' after bootstrap credential update`,
        );
    }
}

/**
 * Bootstrap authentication state on startup.
 * Seeds initial admin user if env variables are provided,
 * or verifies that an admin exists or can be provisioned via OIDC.
 */
export async function bootstrapAuth(): Promise<void> {
    const authConfigs = (getAuthenticationConfigurations() || {}) as Record<
        string,
        any
    >;

    // 1. Check for dedicated Admin env vars
    const adminConfig = get('wud.auth.admin', wudEnvVars) as any;
    if (adminConfig?.user && (adminConfig?.password || adminConfig?.hash)) {
        await bootstrapLocalAdmin(
            adminConfig.user,
            adminConfig.password,
            adminConfig.hash,
            'environment',
        );
    }

    // 2. Check for legacy basic authentication configs (single or multi-user: WUD_AUTH_BASIC_{name}_USER / HASH)
    if (authConfigs.basic && typeof authConfigs.basic === 'object') {
        log.warn(
            'Configuring users via WUD_AUTH_BASIC_* environment variables is deprecated and will be removed in a future release. Please use WUD_AUTH_ADMIN_USER / WUD_AUTH_ADMIN_PASSWORD for initial admin bootstrapping, and manage users directly via the Web UI (Configuration > Users).',
        );
        const entries: Array<{
            user: string;
            password?: string;
            hash?: string;
        }> = [];
        if (authConfigs.basic.user) {
            entries.push({
                user: authConfigs.basic.user,
                password: authConfigs.basic.password,
                hash: authConfigs.basic.hash,
            });
        }
        for (const [, val] of Object.entries(authConfigs.basic)) {
            if (val && typeof val === 'object' && (val as any).user) {
                entries.push({
                    user: (val as any).user,
                    password: (val as any).password,
                    hash: (val as any).hash,
                });
            }
        }
        for (const entry of entries) {
            if (entry.user && (entry.password || entry.hash)) {
                await bootstrapLocalAdmin(
                    entry.user,
                    entry.password,
                    entry.hash,
                    'basic auth configuration',
                );
            }
        }
    }

    // 3. Check if at least one admin exists in database
    const adminCount = await countAdminUsers();
    if (adminCount > 0) {
        log.info(
            `Authentication initialized. Found ${adminCount} administrator account(s).`,
        );
        return;
    }

    // 4. Check if OIDC is configured with an admin group
    const oidcConfig = authConfigs.oidc;
    if (oidcConfig && typeof oidcConfig === 'object') {
        const hasOidcWithAdmin =
            (oidcConfig.discovery && oidcConfig.admingroup) ||
            Object.values(oidcConfig).some(
                (c: any) =>
                    c && typeof c === 'object' && c.discovery && c.admingroup,
            );
        if (hasOidcWithAdmin) {
            log.info(
                'No local administrator found in database, but OIDC is configured with an admin group. Admin access will be granted via OIDC claims.',
            );
            return;
        }
    }

    // 5. Fail-fast
    log.error(
        'Authentication is mandatory. No administrator user exists in the database, and no administrator is configured via environment variables (WUD_AUTH_ADMIN_USER / WUD_AUTH_ADMIN_PASSWORD) or OIDC admin group (WUD_AUTH_OIDC_{name}_ADMINGROUP). Please configure an administrator to start WUD.',
    );
    throw new Error(
        'Authentication is mandatory: No administrator user found. Please set WUD_AUTH_ADMIN_USER and WUD_AUTH_ADMIN_PASSWORD, or configure WUD_AUTH_OIDC_{name}_ADMINGROUP.',
    );
}
