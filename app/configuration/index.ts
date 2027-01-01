import fs from 'fs';
import joi from 'joi';
import { Request } from 'express';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NUMERIC_KEY_PATTERN = /^\d+$/;

function setNestedValue(
    target: Record<string, unknown>,
    path: string,
    value: unknown,
): void {
    if (!path) {
        return;
    }
    const keys = path.split('.');
    let current: Record<string, unknown> = target;
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        if (FORBIDDEN_KEYS.has(key)) {
            return;
        }
        if (i === keys.length - 1) {
            current[key] = value;
        } else {
            const nextKey = keys[i + 1];
            const next = current[key];
            if (NUMERIC_KEY_PATTERN.test(nextKey) && !Array.isArray(next)) {
                current[key] = [];
            } else if (next === null || typeof next !== 'object') {
                current[key] = {};
            }
            current = current[key] as Record<string, unknown>;
        }
    }
}

const VAR_FILE_SUFFIX = '__FILE';

function validateConfigSchema<T>(schema: joi.Schema<T>, raw: unknown): T {
    const validation = schema.validate(raw);
    if (validation.error) {
        throw validation.error;
    }
    return validation.value;
}

/*
 * Get a prop by path from environment variables.
 * @param prop
 * @returns {{}}
 */
export function get(
    prop: string,
    env: Record<string, string | undefined> = process.env,
): Record<string, unknown> {
    const object: Record<string, unknown> = {};
    const envVarPattern = prop.replace(/\./g, '_').toUpperCase();
    const matchingEnvVars = Object.keys(env).filter((envKey) =>
        envKey.startsWith(envVarPattern),
    );
    matchingEnvVars.forEach((matchingEnvVar) => {
        const envVarValue = env[matchingEnvVar];
        const matchingPropPath = matchingEnvVar
            .replace(/_/g, '.')
            .toLowerCase();
        const matchingPropPathWithoutPrefix = matchingPropPath.replace(
            `${prop}.`,
            '',
        );
        setNestedValue(object, matchingPropPathWithoutPrefix, envVarValue);
    });
    return object;
}

/**
 * Lookup external secrets defined in files.
 * @param wudEnvVars
 */
export function replaceSecrets(
    wudEnvVars: Record<string, string | undefined>,
): void {
    const secretFileEnvVars = Object.keys(wudEnvVars).filter((wudEnvVar) =>
        wudEnvVar.toUpperCase().endsWith(VAR_FILE_SUFFIX),
    );
    secretFileEnvVars.forEach((secretFileEnvVar) => {
        const secretKey = secretFileEnvVar.replace(VAR_FILE_SUFFIX, '');
        const secretFilePath = wudEnvVars[secretFileEnvVar];
        const secretFileValue = fs
            .readFileSync(secretFilePath as fs.PathOrFileDescriptor, 'utf-8')
            .trim();
        delete wudEnvVars[secretFileEnvVar];
        wudEnvVars[secretKey] = secretFileValue;
    });
}

// 1. Get a copy of all wud related env vars
export const wudEnvVars: Record<string, string | undefined> = {};
Object.keys(process.env)
    .filter((envVar) => envVar.toUpperCase().startsWith('WUD'))
    .forEach((wudEnvVar) => {
        wudEnvVars[wudEnvVar] = process.env[wudEnvVar];
    });

// 2. Replace all secret files referenced by their secret values
replaceSecrets(wudEnvVars);

export function getVersion(): string {
    if (wudEnvVars.WUD_VERSION) {
        return wudEnvVars.WUD_VERSION;
    }
    try {
        const pkg = require('../package.json') as { version?: string };
        return pkg.version || 'unknown';
    } catch {
        try {
            const pkg = require('../../package.json') as { version?: string };
            return pkg.version || 'unknown';
        } catch {
            return 'unknown';
        }
    }
}

export function getLogLevel(): string {
    return wudEnvVars.WUD_LOG_LEVEL || 'info';
}
/**
 * Get watcher configuration.
 */
export function getWatcherConfigurations(): Record<string, unknown> {
    return get('wud.watcher', wudEnvVars);
}

/**
 * Get trigger configurations.
 */
export function getTriggerConfigurations(): Record<string, unknown> {
    return get('wud.trigger', wudEnvVars);
}

export const DEFAULT_REGISTRY_PROVIDERS = [
    'alibaba',
    'codeberg',
    'docr',
    'ecr',
    'elastic',
    'forgejo',
    'gcr',
    'ghcr',
    'gitea',
    'gitlab',
    'harbor',
    'hub',
    'icr',
    'jfrog',
    'linode',
    'lscr',
    'nexus',
    'ocir',
    'proget',
    'quay',
    'scaleway',
    'trueforge',
] as const;

const DEFAULT_REGISTRY_PROVIDER_SET: ReadonlySet<string> = new Set(
    DEFAULT_REGISTRY_PROVIDERS,
);

/**
 * Get registry configurations.
 * @returns {*}
 */
export function getRegistryConfigurations(): Record<string, unknown> {
    const { ...providers } = get('wud.registry', wudEnvVars);
    delete providers.defaults;
    return providers;
}

/**
 * Get default registry auto-registration configuration (WUD_REGISTRY_DEFAULTS).
 * Returns `true` to register all built-in defaults, `false` to disable all,
 * or a normalized array of allowed default provider names.
 */
export function getRegistryDefaults(): boolean | string[] {
    const { defaults } = get('wud.registry', wudEnvVars) as {
        defaults?: unknown;
    };
    const defaultsSchema = joi
        .alternatives()
        .try(
            joi.boolean(),
            joi
                .string()
                .trim()
                .custom((value: string, helpers) => {
                    const providers = value
                        .split(',')
                        .map((part) => part.trim().toLowerCase());
                    if (providers.some((part) => part.length === 0)) {
                        return helpers.message({
                            custom: `WUD_REGISTRY_DEFAULTS contains an empty provider entry. Expected true, false, or a comma-separated list of built-in default providers (${DEFAULT_REGISTRY_PROVIDERS.join(', ')})`,
                        });
                    }
                    const invalidProviders = providers.filter(
                        (provider) =>
                            !DEFAULT_REGISTRY_PROVIDER_SET.has(provider),
                    );
                    if (invalidProviders.length > 0) {
                        return helpers.message({
                            custom: `Unknown default registry provider(s) in WUD_REGISTRY_DEFAULTS: ${invalidProviders.join(', ')}. Allowed providers: ${DEFAULT_REGISTRY_PROVIDERS.join(', ')}`,
                        });
                    }
                    return [...new Set(providers)];
                }),
        )
        .default(true)
        .label('WUD_REGISTRY_DEFAULTS');

    return validateConfigSchema(
        defaultsSchema as unknown as joi.Schema<boolean | string[]>,
        defaults,
    );
}

/**
 * Get authentication configurations.
 * @returns {*}
 */
export function getAuthenticationConfigurations(): Record<string, unknown> {
    const authConfigs = get('wud.auth', wudEnvVars);
    if (authConfigs && typeof authConfigs === 'object') {
        const { ...providers } = authConfigs;
        delete providers.admin;
        delete providers.session;
        return providers;
    }
    return authConfigs;
}

/**
 * Get Input configurations.
 */
export function getStoreConfiguration(): Record<string, unknown> {
    return get('wud.store', wudEnvVars);
}

export interface ServerTlsConfiguration {
    enabled: boolean;
    key?: string;
    cert?: string;
}

export interface ServerCorsConfiguration {
    enabled: boolean;
    origin: string;
    methods: string;
}

export interface ServerFeatureConfiguration {
    delete: boolean;
}

export interface ServerUiConfiguration {
    itemsperpage: number;
}

export interface ServerConfiguration {
    enabled: boolean;
    port: number;
    tls: ServerTlsConfiguration;
    cors: ServerCorsConfiguration;
    basepath: string;
    feature: ServerFeatureConfiguration;
    ui: ServerUiConfiguration;
}

interface RawServerConfiguration extends Omit<ServerConfiguration, 'ui'> {
    ui: {
        itemsperpage: number | 'all';
    };
}

/**
 * Get Server configurations.
 */
export function getServerConfiguration(): ServerConfiguration {
    const configurationFromEnv = get('wud.server', wudEnvVars);
    const configurationSchema = joi.object<RawServerConfiguration>().keys({
        enabled: joi.boolean().default(true),
        port: joi.number().default(3000).integer().min(0).max(65535),
        tls: joi
            .object({
                enabled: joi.boolean().default(false),
                key: joi.string().when('enabled', {
                    is: true,
                    then: joi.required(),
                    otherwise: joi.optional(),
                }),
                cert: joi.string().when('enabled', {
                    is: true,
                    then: joi.required(),
                    otherwise: joi.optional(),
                }),
            })
            .default({}),
        cors: joi
            .object({
                enabled: joi.boolean().default(false),
                origin: joi.string().default('*'),
                methods: joi.string().default('GET,HEAD,PUT,PATCH,POST,DELETE'),
            })
            .default({}),
        basepath: joi.string().default('/'),
        feature: joi
            .object({
                delete: joi.boolean().default(true),
            })
            .default({
                delete: true,
            }),
        ui: joi
            .object({
                itemsperpage: joi
                    .alternatives()
                    .try(
                        joi.number().integer().valid(10, 25, 50, 100, -1),
                        joi.string().trim().lowercase().valid('all'),
                    )
                    .default(10),
            })
            .default({
                itemsperpage: 10,
            }),
    });

    const validated = validateConfigSchema(
        configurationSchema,
        configurationFromEnv || {},
    );
    if (validated.ui?.itemsperpage === 'all') {
        validated.ui.itemsperpage = -1;
    }
    return validated as ServerConfiguration;
}

export interface PrometheusConfiguration {
    enabled: boolean;
    auth: boolean;
}

/**
 * Get Prometheus configurations.
 */
export function getPrometheusConfiguration(): PrometheusConfiguration {
    const configurationFromEnv = get('wud.prometheus', wudEnvVars);
    const configurationSchema = joi.object<PrometheusConfiguration>().keys({
        enabled: joi.boolean().default(true),
        auth: joi.boolean().default(true),
    });

    return validateConfigSchema(
        configurationSchema,
        configurationFromEnv || {},
    );
}

export type McpMode = 'readonly' | 'manage' | 'full';

export interface McpConfiguration {
    enabled: boolean;
    mode: McpMode;
    ratelimit: number;
    allowedOrigins: string[];
}

interface RawMcpConfiguration {
    enabled: boolean;
    mode: McpMode;
    ratelimit: number;
    allowed?: {
        origins?: string;
    };
    allowedorigins?: string;
}

/**
 * Get MCP server configuration (WUD_MCP_*).
 */
export function getMcpConfiguration(): McpConfiguration {
    const configurationFromEnv = get('wud.mcp', wudEnvVars);
    const configurationSchema = joi.object<RawMcpConfiguration>().keys({
        enabled: joi.boolean().default(false),
        mode: joi
            .string()
            .trim()
            .lowercase()
            .valid('readonly', 'manage', 'full')
            .default('readonly'),
        ratelimit: joi.number().integer().min(0).default(60),
        allowed: joi
            .object({
                origins: joi.string().allow('').optional(),
            })
            .optional(),
        allowedorigins: joi.string().allow('').optional(),
    });

    const validated = validateConfigSchema(
        configurationSchema,
        configurationFromEnv || {},
    );

    const rawOrigins =
        validated.allowed?.origins ?? validated.allowedorigins ?? '';
    const allowedOrigins =
        typeof rawOrigins === 'string' && rawOrigins.trim() !== ''
            ? [
                  ...new Set(
                      rawOrigins
                          .split(',')
                          .map((origin) => origin.trim())
                          .filter((origin) => origin.length > 0),
                  ),
              ]
            : [];

    return {
        enabled: validated.enabled,
        mode: validated.mode,
        ratelimit: validated.ratelimit,
        allowedOrigins,
    };
}

export function getPublicUrl(req: Request): string {
    const publicUrl = wudEnvVars.WUD_PUBLIC_URL;
    // Try to guess from request if not explicitly configured
    const origin =
        publicUrl ?? `${req.protocol}://${req.headers.host ?? req.hostname}`;
    const basepath = getServerConfiguration().basepath;
    if (basepath === '/') {
        return origin.replace(/\/$/, '');
    }
    return `${origin.replace(/\/$/, '')}${basepath}`;
}
