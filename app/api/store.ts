import express, { Request, Response, Router } from 'express';
import nocache from './nocache';
import { requireRole } from './rbac';
import { store } from '../store';

/**
 * Get store infos.
 */
export function getStore(_req: Request, res: Response): void {
    res.status(200).json({
        configuration: store.getConfiguration(),
    });
}

/**
 * Init Router.
 */
export function init(): Router {
    const router = express.Router();
    router.use(nocache());
    router.get('/', requireRole(['admin'], 'read'), getStore);
    return router;
}
