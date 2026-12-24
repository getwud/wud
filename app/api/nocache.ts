import { Request, Response, NextFunction, RequestHandler } from 'express';

/**
 * Middleware that disables HTTP response caching.
 */
export default function nocache(): RequestHandler {
    return (_req: Request, res: Response, next: NextFunction): void => {
        res.setHeader(
            'Cache-Control',
            'no-store, no-cache, must-revalidate, proxy-revalidate',
        );
        res.setHeader('Surrogate-Control', 'no-store');
        next();
    };
}
