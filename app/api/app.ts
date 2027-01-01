import express, { Request, Response, Router } from 'express';
import nocache from './nocache';
import * as storeApp from '../store/app';

/**
 * App infos router.
 */
const router: Router = express.Router();

/**
 * Get app infos.
 */
export function getAppInfos(_req: Request, res: Response): void {
    res.status(200).json(storeApp.getAppInfos());
}

/**
 * Init Router.
 */
export function init(): Router {
    router.use(nocache());
    router.get('/', getAppInfos);
    return router;
}
