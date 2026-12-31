// @ts-nocheck
import express from 'express';
import nocache from './nocache';
import { requireRole } from './rbac';
import { store } from '../store';

/**
 * Get store infos.
 * @param req
 * @param res
 */
export function getStore(req, res) {
    res.status(200).json({
        configuration: store.getConfiguration(),
    });
}

/**
 * Init Router.
 * @returns {*}
 */
export function init() {
    const router = express.Router();
    router.use(nocache());
    router.get('/', requireRole(['admin'], 'read'), getStore);
    return router;
}
