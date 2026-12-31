// @ts-nocheck
import express from 'express';
import nocache from './nocache';
import { isAdminRequest, requireRole } from './rbac';
import { getServerConfiguration } from '../configuration';

/**
 * Get server infos.
 * @param req
 * @param res
 */
export function getServer(req, res) {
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
 * @returns {*}
 */
export function init() {
    const router = express.Router();
    router.use(nocache());
    router.get('/', requireRole(['admin', 'rw', 'ro'], 'read'), getServer);
    return router;
}
