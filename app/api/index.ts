import fs from 'fs';
import http from 'http';
import https from 'https';
import express from 'express';
import cors from 'cors';
import logger from '../log';
import * as auth from './auth';
import * as apiRouter from './api';
import * as uiRouter from './ui';
import * as prometheusRouter from './prometheus';
import * as healthRouter from './health';
import * as mcpRouter from '../mcp/router';
import { getMcpConfiguration, getServerConfiguration } from '../configuration';

const log = logger.child({ component: 'api' });

const configuration = getServerConfiguration();

let server: http.Server | https.Server | undefined;

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Init Http API.
 */
export async function init(): Promise<void> {
    // Start API if enabled
    if (configuration.enabled) {
        log.debug(
            `API/UI enabled => Start Http listener on port ${configuration.port}`,
        );

        // Init Express app
        const app = express();

        // Trust proxy (helpful to resolve public facing hostname & protocol)
        app.set('trust proxy', true);

        // Replace undefined values by null to prevent them from being removed from json responses
        app.set('json replacer', (_key: string, value: unknown) =>
            value === undefined ? null : value,
        );

        if (configuration.cors.enabled) {
            log.warn(
                `CORS is enabled, please make sure that the provided configuration is not a security breech (${JSON.stringify(configuration.cors)})`,
            );
            app.use(
                cors({
                    origin: configuration.cors.origin,
                    methods: configuration.cors.methods,
                }),
            );
        }

        // Init auth
        auth.init(app);

        // Parse json payloads
        app.use(express.json());

        // Mount Healthcheck
        app.use('/health', healthRouter.init());

        // Mount API
        app.use('/api', apiRouter.init());

        // Mount Prometheus metrics
        app.use('/metrics', prometheusRouter.init());

        // Mount embedded MCP server when explicitly enabled (before UI catch-all)
        const mcpConfiguration =
            typeof getMcpConfiguration === 'function'
                ? getMcpConfiguration()
                : undefined;
        if (mcpConfiguration?.enabled) {
            log.info(
                `Embedded MCP server enabled at /mcp (mode=${mcpConfiguration.mode}, ratelimit=${mcpConfiguration.ratelimit}/min)`,
            );
            app.use('/mcp', mcpRouter.init(mcpConfiguration));
        }

        // Serve ui (resulting from ui built & copied on docker build)
        app.use('/', uiRouter.init());

        if (configuration.tls.enabled) {
            let serverKey: Buffer;
            let serverCert: Buffer;
            try {
                serverKey = fs.readFileSync(configuration.tls.key);
            } catch (e: unknown) {
                log.error(
                    `Unable to read the key file under ${configuration.tls.key} (${getErrorMessage(e)})`,
                );
                throw e;
            }
            try {
                serverCert = fs.readFileSync(configuration.tls.cert);
            } catch (e: unknown) {
                log.error(
                    `Unable to read the cert file under ${configuration.tls.cert} (${getErrorMessage(e)})`,
                );
                throw e;
            }
            server = https
                .createServer({ key: serverKey, cert: serverCert }, app)
                .listen(configuration.port, () => {
                    log.info(
                        `Server listening on port ${configuration.port} (HTTPS)`,
                    );
                });
        } else {
            // Listen plain HTTP
            server = app.listen(configuration.port, () => {
                log.info(
                    `Server listening on port ${configuration.port} (HTTP)`,
                );
            });
        }
    } else {
        log.debug('API/UI disabled');
    }
}

/**
 * Stop HTTP/HTTPS server and close connections.
 */
export async function close(): Promise<void> {
    if (!server) {
        return;
    }
    const currentServer = server;
    server = undefined;
    log.info('Closing API server');
    if (typeof apiRouter.close === 'function') {
        apiRouter.close();
    }
    return new Promise((resolve, reject) => {
        currentServer.close((err) => {
            if (err) {
                log.error(`Error closing API server: ${err.message}`);
                return reject(err);
            }
            log.info('API server closed');
            resolve();
        });
        if (typeof currentServer.closeIdleConnections === 'function') {
            currentServer.closeIdleConnections();
        }
        if (typeof currentServer.closeAllConnections === 'function') {
            currentServer.closeAllConnections();
        }
    });
}

export const stop = close;

export function getServer(): http.Server | https.Server | undefined {
    return server;
}
