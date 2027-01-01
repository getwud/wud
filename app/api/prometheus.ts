import express, { Request, Response, Router } from 'express';
import nocache from './nocache';
import { output } from '../prometheus';
import { requireAuthentication } from './auth';
import { requireTokenScope } from './rbac';
import { getPrometheusConfiguration } from '../configuration';

/**
 * Return Prometheus Metrics as String.
 */
async function outputMetrics(_req: Request, res: Response): Promise<void> {
    res.status(200)
        .type('text')
        .send(await output());
}

/**
 * Init Router.
 */
export function init(): Router {
    const router = express.Router();
    router.use(nocache());

    const prometheusConfiguration = getPrometheusConfiguration();

    // Routes to protect after this line
    if (prometheusConfiguration.auth === true) {
        router.use(requireAuthentication);
        router.use(requireTokenScope('read'));
    }

    router.get('/', outputMetrics);
    return router;
}
