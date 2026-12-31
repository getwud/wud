import crypto from 'crypto';
import os from 'os';
import express from 'express';
import session from 'express-session';
import passport, { Strategy } from 'passport';
import * as registry from '../registry';
import log from '../log';
import { getVersion, wudEnvVars } from '../configuration';
import SqliteSessionStore from './SqliteSessionStore';
import Authentication, {
    StrategyDescription,
} from '../authentications/providers/Authentication';
import {
    getUserById,
    countLocalUsers,
    deleteSessionsByUserId,
    toSafeUser,
    UserRole,
    UserProvider,
    UserPreferences,
} from '../store/user';
import { verifyToken } from '../store/token';
import { requireTokenScope } from './rbac';

export type BearerVerifyDone = (
    err: unknown,
    user?: Express.User | false,
) => void;

export type BearerVerifyFunction = (
    token: string,
    done: BearerVerifyDone,
) => void;

/**
 * HTTP Bearer Token Strategy extending Passport Strategy directly.
 */
export class BearerStrategy extends Strategy {
    public name = 'bearer';
    private readonly verify: BearerVerifyFunction;

    constructor(verify: BearerVerifyFunction) {
        super();
        this.verify = verify;
    }

    authenticate(req: express.Request): void {
        const headers = req.headers as
            Record<string, string | string[] | undefined> | undefined;
        const rawAuth = headers
            ? headers.authorization || headers.Authorization
            : undefined;
        const authorization = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;

        if (!authorization) {
            return this.fail(401);
        }

        const parts = authorization.split(' ');
        if (parts.length !== 2) {
            return this.fail(400);
        }

        const [scheme, token] = parts;
        if (!/^Bearer$/i.test(scheme) || !token) {
            return this.fail(401);
        }

        this.verify(token, (err, user) => {
            if (err) {
                return this.error(err);
            }
            if (!user) {
                return this.fail(401);
            }
            this.success(user);
        });
    }
}

export interface SessionUser {
    id: string;
    username: string;
    role: UserRole;
    provider: UserProvider;
    preferences?: UserPreferences | null;
}

/**
 * Rotate the current browser session ID and re-establish Passport session state.
 * Returns the new session ID, or undefined when not using a cookie-backed session.
 */
export async function rotateSession(
    req: express.Request,
    sessionUser: SessionUser,
): Promise<string | undefined> {
    const authenticatedUser = (
        req as express.Request & { user?: { token?: unknown } }
    ).user;
    if (authenticatedUser?.token || !req.session) {
        return undefined;
    }

    if (typeof req.login === 'function') {
        await new Promise<void>((resolve, reject) => {
            req.login(sessionUser, (err) => {
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
        return req.sessionID;
    }

    if (typeof req.session.regenerate === 'function') {
        await new Promise<void>((resolve, reject) => {
            req.session.regenerate((err) => {
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
        (
            req.session as session.Session & {
                passport?: { user?: string };
            }
        ).passport = {
            user: JSON.stringify(sessionUser),
        };
        if (typeof req.session.save === 'function') {
            await new Promise<void>((resolve, reject) => {
                req.session.save((err) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve();
                    }
                });
            });
        }
        return req.sessionID;
    }

    return req.sessionID;
}

/**
 * Rotate the current browser session and revoke all other sessions for the user.
 * Fails closed by purging all sessions for the user if session rotation throws.
 */
export async function rotateAndRevokeOtherSessions(
    req: express.Request,
    user: SessionUser,
): Promise<number> {
    const rotate =
        typeof exports === 'object' &&
        exports !== null &&
        typeof (exports as { rotateSession?: typeof rotateSession })
            .rotateSession === 'function'
            ? (exports as { rotateSession: typeof rotateSession }).rotateSession
            : rotateSession;
    let newSid: string | undefined;
    try {
        newSid = await rotate(req, user);
    } catch (err) {
        await deleteSessionsByUserId(user.id);
        throw err;
    }
    return deleteSessionsByUserId(user.id, newSid);
}

const router = express.Router();

// The configured strategy ids.
const STRATEGY_IDS: string[] = [];

// Constant WUD namespace for uuid v5 bound sessions.
const WUD_NAMESPACE = 'dee41e92-5fc4-460e-beec-528c9ea7d760';

// express-session recommends a secret with at least 32 characters.
const MIN_SESSION_SECRET_LENGTH = 32;

/**
 * Get all strategies id.
 */
export function getAllIds() {
    return STRATEGY_IDS;
}

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function getFirstHeaderValue(
    header: string | string[] | undefined,
): string | undefined {
    const raw = Array.isArray(header) ? header[0] : header;
    if (typeof raw !== 'string') {
        return undefined;
    }
    const first = raw.split(',')[0]?.trim();
    return first || undefined;
}

function normalizeHostForProtocol(
    rawHost: string,
    protocol: string,
): string | undefined {
    try {
        return new URL(`${protocol}//${rawHost}`).host.toLowerCase();
    } catch {
        return undefined;
    }
}

function getExpectedTargetHost(req: express.Request): string | undefined {
    const trustProxy = req.app ? Boolean(req.app.get('trust proxy')) : true;
    const headers = req.headers as
        Record<string, string | string[] | undefined> | undefined;
    if (!headers) {
        return undefined;
    }
    const forwardedHost = trustProxy
        ? getFirstHeaderValue(headers['x-forwarded-host'])
        : undefined;
    return forwardedHost || getFirstHeaderValue(headers.host);
}

function isMatchingTargetHost(
    headerUrl: string,
    req: express.Request,
): boolean {
    let parsed: URL;
    try {
        parsed = new URL(headerUrl);
    } catch {
        return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return false;
    }
    const targetHost = getExpectedTargetHost(req);
    if (!targetHost) {
        return false;
    }
    const expectedHost = normalizeHostForProtocol(targetHost, parsed.protocol);
    if (!expectedHost) {
        return false;
    }
    return parsed.host.toLowerCase() === expectedHost;
}

/**
 * Express middleware protecting cookie-authenticated state-changing requests
 * against Cross-Site Request Forgery (CSRF) using Fetch Metadata and Origin/Referer validation.
 */
export function requireCsrfProtection(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
): void {
    const method = (req.method || 'GET').toUpperCase();
    if (SAFE_HTTP_METHODS.has(method)) {
        next();
        return;
    }

    const headers = req.headers as
        Record<string, string | string[] | undefined> | undefined;
    const rawAuth = headers
        ? headers.authorization || headers.Authorization
        : undefined;
    const authorization = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
    if (
        typeof authorization === 'string' &&
        /^(Bearer|Basic)\s+\S/i.test(authorization.trim())
    ) {
        next();
        return;
    }

    const rawSecFetchSite = headers?.['sec-fetch-site'];
    if (rawSecFetchSite !== undefined) {
        const secFetchSite =
            getFirstHeaderValue(rawSecFetchSite)?.toLowerCase();
        if (secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
            res.status(403).json({ error: 'Cross-site request forbidden' });
            return;
        }
    }

    const rawOrigin = headers?.origin;
    if (rawOrigin !== undefined) {
        const origin = getFirstHeaderValue(rawOrigin);
        if (!origin || !isMatchingTargetHost(origin, req)) {
            res.status(403).json({ error: 'Cross-site request forbidden' });
            return;
        }
        next();
        return;
    }

    const rawReferer = headers?.referer;
    if (rawReferer !== undefined) {
        const referer = getFirstHeaderValue(rawReferer);
        if (!referer || !isMatchingTargetHost(referer, req)) {
            res.status(403).json({ error: 'Cross-site request forbidden' });
            return;
        }
        next();
        return;
    }

    next();
}

/**
 * Express middleware to protect routes.
 */
export function requireAuthentication(req, res, next): any {
    if (req.isAuthenticated()) {
        return next();
    }
    const authHeader = req.headers?.authorization;
    if (typeof authHeader === 'string' && /^Bearer\s+/i.test(authHeader)) {
        return passport.authenticate('bearer', { session: false })(
            req,
            res,
            next,
        );
    }
    return passport.authenticate(getAllIds(), { session: true })(
        req,
        res,
        next,
    );
}

/**
 * Get cookie max age.
 */
function getCookieMaxAge(days: number) {
    return 3600 * 1000 * 24 * days;
}

/**
 * Generate an RFC 4122 version 5 (SHA-1) UUID.
 */
export function uuidv5(name: string, namespace: string): string {
    const namespaceBytes = Buffer.from(namespace.replace(/-/g, ''), 'hex');
    const hash = crypto
        .createHash('sha1')
        .update(namespaceBytes)
        .update(Buffer.from(name, 'utf8'))
        .digest();
    hash[6] = (hash[6] & 0x0f) | 0x50;
    hash[8] = (hash[8] & 0x3f) | 0x80;
    const hex = hash.subarray(0, 16).toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Resolve the first deterministic non-internal, non-zero MAC address.
 */
export function getMacAddress(): string {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces).sort()) {
        const entries = interfaces[name];
        if (!entries) {
            continue;
        }
        for (const entry of entries) {
            if (
                !entry.internal &&
                entry.mac &&
                entry.mac !== '00:00:00:00:00:00'
            ) {
                return entry.mac;
            }
        }
    }
    return '00:00:00:00:00:00';
}

/**
 * Get the configured session secret, or the version and MAC-bound fallback.
 */
export function getSessionSecretKey() {
    const configuredSecret = (wudEnvVars as Record<string, unknown>)
        .WUD_AUTH_SESSION_SECRET;
    if (configuredSecret !== undefined) {
        if (
            typeof configuredSecret !== 'string' ||
            configuredSecret.trim().length === 0 ||
            configuredSecret.trim().length < MIN_SESSION_SECRET_LENGTH
        ) {
            throw new Error(
                `WUD_AUTH_SESSION_SECRET must be a non-empty value of at least ${MIN_SESSION_SECRET_LENGTH} characters`,
            );
        }
        return configuredSecret;
    }

    const stringToHash = `wud.${getVersion()}.${getMacAddress()}`;
    return uuidv5(stringToHash, WUD_NAMESPACE);
}

/**
 * Register a strategy to passport.
 */
function useStrategy(authentication: Authentication, app) {
    try {
        const strategy = authentication.getStrategy(app);
        passport.use(authentication.getId(), strategy);
        STRATEGY_IDS.push(authentication.getId());
    } catch (e) {
        log.warn(
            `Unable to apply authentication ${authentication.getId()} (${e.message})`,
        );
    }
}

async function getUniqueStrategies() {
    const strategies = Object.values(registry.getState().authentication).map(
        (authentication) => authentication.getStrategyDescription(),
    );
    const uniqueStrategies: StrategyDescription[] = [];
    strategies.forEach((strategy) => {
        if (
            !uniqueStrategies.find(
                (item) =>
                    item.type === strategy.type && item.name === strategy.name,
            )
        ) {
            uniqueStrategies.push(strategy);
        }
    });

    // If basic strategy is present, only expose it if there is at least one local user in the database
    const hasBasic = uniqueStrategies.find((s) => s.type === 'basic');
    if (hasBasic) {
        const localUserCount = await countLocalUsers();
        if (localUserCount === 0) {
            return uniqueStrategies
                .filter((s) => s.type !== 'basic')
                .sort((s1, s2) => s1.name.localeCompare(s2.name));
        }
    }

    return uniqueStrategies.sort((s1, s2) => s1.name.localeCompare(s2.name));
}

/**
 * Return the registered strategies from the registry.
 */
async function getStrategies(req, res) {
    res.json(await getUniqueStrategies());
}

async function getLogoutRedirectUrl() {
    const strategies = await getUniqueStrategies();
    const strategyWithRedirectUrl = strategies.find(
        (strategy) => strategy.logoutUrl,
    );
    if (strategyWithRedirectUrl) {
        return strategyWithRedirectUrl.logoutUrl;
    }
    return undefined;
}

/**
 * Get current user.
 */
function getUser(req, res) {
    if (!req.user) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    res.status(200).json(toSafeUser(req.user));
}

/**
 * Login user (and return it).
 */
function login(req, res) {
    return getUser(req, res);
}

/**
 * Logout current user.
 */
async function logout(req, res) {
    req.logout(() => {});
    res.status(200).json({
        logoutUrl: await getLogoutRedirectUrl(),
    });
}

let sessionStore: SqliteSessionStore | undefined;
/**
 * Init auth (passport.js).
 */
export function init(app) {
    sessionStore = new SqliteSessionStore();
    // Init express session
    app.use(
        session({
            store: sessionStore,
            secret: getSessionSecretKey(),
            resave: false,
            saveUninitialized: false,
            cookie: {
                httpOnly: true,
                sameSite: 'lax',
                maxAge: getCookieMaxAge(7),
            },
        }),
    );

    // Init passport middleware
    app.use(passport.initialize());
    app.use(passport.session());

    // Register Bearer strategy for API Tokens
    passport.use(
        'bearer',
        new BearerStrategy(async (token, done) => {
            try {
                const result = await verifyToken(token);
                if (!result) {
                    return done(null, false);
                }
                const userWithToken = {
                    ...result.user,
                    token: result.token,
                };
                return done(null, userWithToken);
            } catch (err) {
                return done(err);
            }
        }),
    );

    // Register all authentications
    Object.values(registry.getState().authentication).forEach(
        (authentication) => useStrategy(authentication, app),
    );

    passport.serializeUser((user, done) => {
        done(null, JSON.stringify(user));
    });

    passport.deserializeUser(async (serialized: unknown, done) => {
        try {
            const parsed =
                typeof serialized === 'string'
                    ? JSON.parse(serialized)
                    : serialized;
            if (
                parsed &&
                typeof parsed === 'object' &&
                'id' in parsed &&
                (parsed as { id?: unknown }).id
            ) {
                const dbUser = await getUserById(
                    String((parsed as { id: unknown }).id),
                );
                if (dbUser) {
                    return done(null, {
                        id: dbUser.id,
                        username: dbUser.username,
                        role: dbUser.role,
                        provider: dbUser.provider,
                        preferences: dbUser.preferences,
                    });
                }
            }
            return done(null, false);
        } catch (e) {
            return done(e);
        }
    });

    // Return strategies
    router.get('/strategies', getStrategies);

    // Routes to protect after this line
    router.use(requireAuthentication);
    router.use(requireCsrfProtection);
    router.use(requireTokenScope());

    // Add login/logout routes
    router.post('/login', login);

    router.get('/user', getUser);

    router.post('/logout', logout);

    app.use('/auth', router);
}
