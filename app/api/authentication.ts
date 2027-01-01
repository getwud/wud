import { Request, Response, Router } from 'express';
import * as component from './component';

export function getAuthentications(req: Request, res: Response): void {
    component.getAll(req, res, 'authentication');
}

export function getAuthentication(req: Request, res: Response): void {
    component.getById(req, res, 'authentication');
}

/**
 * Init Router.
 */
export function init(): Router {
    return component.init('authentication', { adminOnlyList: true });
}
