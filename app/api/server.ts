import express, { Request, Response, Router } from 'express';
import nocache from './nocache';
import { isAdminRequest, requireRole } from './rbac';
import { getServerConfiguration } from '../configuration';

/**
 * Get server infos.
 */
export function getServer(req: Request, res: Response): void {
    const configuration = getServerConfiguration();
    if (isAdminRequest(req)) {
        res.status(200).json({ configuration });
    } else {
        res.status(200).json({
            configuration: {
                feature: configuration.feature,
                ui: configuration.ui,
            },
        });
    }
}

/**
 * Init Router.
 */
export function init(): Router {
    const router = express.Router();
    router.use(nocache());
    router.get('/', requireRole(['admin', 'rw', 'ro'], 'read'), getServer);
    return router;
}
