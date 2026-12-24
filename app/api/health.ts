import express, { Request, Response, Router } from 'express';
import nocache from './nocache';

/**
 * Healthcheck router.
 */
const router = express.Router();

/**
 * Init Router.
 */
export function init(): Router {
    router.use(nocache());
    router.get('/', (_req: Request, res: Response) => {
        res.json({ uptime: process.uptime() });
    });
    return router;
}
