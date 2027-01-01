import { Request, Response, Router } from 'express';
import * as component from './component';

export function getWatchers(req: Request, res: Response): void {
    component.getAll(req, res, 'watcher');
}

export function getWatcher(req: Request, res: Response): void {
    component.getById(req, res, 'watcher');
}

/**
 * Init Router.
 */
export function init(): Router {
    return component.init('watcher');
}
