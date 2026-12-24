import { Request, Response, NextFunction } from 'express';
import nocache from './nocache';

describe('nocache middleware', () => {
    test('sets no-cache headers and calls next', () => {
        const middleware = nocache();
        const setHeader = jest.fn();
        const next = jest.fn() as NextFunction;

        middleware({} as Request, { setHeader } as unknown as Response, next);

        expect(setHeader).toHaveBeenCalledWith(
            'Cache-Control',
            'no-store, no-cache, must-revalidate, proxy-revalidate',
        );
        expect(setHeader).toHaveBeenCalledWith('Surrogate-Control', 'no-store');
        expect(next).toHaveBeenCalledTimes(1);
    });
});
