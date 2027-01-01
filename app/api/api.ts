import express, { Request, Response, Router } from 'express';
import fs from 'fs';
import path from 'path';
import swaggerUi, { JsonObject } from 'swagger-ui-express';
import yaml from 'yaml';
import * as appRouter from './app';
import * as containerRouter from './container';
import * as watcherRouter from './watcher';
import * as triggerRouter from './trigger';
import * as registryRouter from './registry';
import * as authenticationRouter from './authentication';
import * as logRouter from './log';
import * as storeRouter from './store';
import * as serverRouter from './server';
import * as userRouter from './user';
import * as profileRouter from './profile';
import * as eventRouter from './event';
import { requireAuthentication, requireCsrfProtection } from './auth';
import { requireTokenScope } from './rbac';

/**
 * Init the API router.
 */
export function init(): Router {
    const router = express.Router();

    const specPath = path.join(__dirname, 'openapi.yaml');
    let swaggerDocument: JsonObject;
    try {
        swaggerDocument = yaml.parse(
            fs.readFileSync(specPath, 'utf8'),
        ) as JsonObject;
    } catch {
        swaggerDocument = {};
    }

    // Provide the OpenAPI spec for Docusaurus, API clients, or download
    router.get('/openapi.yaml', (_req: Request, res: Response) => {
        res.sendFile(specPath);
    });

    router.get('/openapi.json', (_req: Request, res: Response) => {
        res.json(swaggerDocument);
    });

    // Swagger UI
    router.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));

    // Mount app router
    router.use('/app', appRouter.init());

    // Registry notifications authenticate independently with their receiver secret.
    router.use('/registries', registryRouter.initEvents());

    // Routes to protect after this line
    router.use(requireAuthentication);
    router.use(requireCsrfProtection);
    router.use(requireTokenScope());

    // Mount events router
    router.use('/events', eventRouter.init());

    // Mount user router (Admin only)
    router.use('/users', userRouter.init());

    // Mount profile & tokens router (all authenticated users)
    router.use('/profile', profileRouter.init());

    // Mount log router
    router.use('/log', logRouter.init());

    // Mount store router
    router.use('/store', storeRouter.init());

    // Mount server router
    router.use('/server', serverRouter.init());

    // Mount container router
    router.use('/containers', containerRouter.init());

    // Mount trigger router
    router.use('/triggers', triggerRouter.init());

    // Mount watcher router
    router.use('/watchers', watcherRouter.init());

    // Mount registry router
    router.use('/registries', registryRouter.init());

    // Mount auth
    router.use('/authentications', authenticationRouter.init());

    // All other API routes => 404
    router.use((_req: Request, res: Response) => {
        res.sendStatus(404);
    });

    return router;
}

/**
 * Close all long-lived API streaming connections (SSE).
 */
export function close(): void {
    eventRouter.close();
    logRouter.close();
}
