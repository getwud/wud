import { Request } from 'express';
import OidcStrategy from './OidcStrategy';
import log from '../../../log';

let oidcStrategy: OidcStrategy & {
    success: jest.Mock;
    fail: jest.Mock;
};

beforeEach(() => {
    jest.resetAllMocks();
    oidcStrategy = new OidcStrategy(log) as OidcStrategy & {
        success: jest.Mock;
        fail: jest.Mock;
    };
    oidcStrategy.success = jest.fn();
    oidcStrategy.fail = jest.fn();
});

test('authenticate should return user from session if authenticated', () => {
    const user = { id: 'u1', username: 'alice', role: 'admin' };
    oidcStrategy.authenticate({
        isAuthenticated: () => true,
        user,
        headers: {},
    } as unknown as Request);
    expect(oidcStrategy.success).toHaveBeenCalledWith(user);
    expect(oidcStrategy.fail).not.toHaveBeenCalled();
});

test('authenticate should fail with 401 when no existing session', () => {
    oidcStrategy.authenticate({
        isAuthenticated: () => false,
        headers: {},
        originalUrl: '/api/containers',
    } as unknown as Request);
    expect(oidcStrategy.fail).toHaveBeenCalledWith(401);
    expect(oidcStrategy.success).not.toHaveBeenCalled();
});

test('authenticate should reject Bearer access tokens with 401', () => {
    oidcStrategy.authenticate({
        isAuthenticated: () => false,
        headers: {
            authorization: 'Bearer eyJhbGciOiJSUzI1NiJ9.oidc-access-token',
        },
        originalUrl: '/api/containers',
    } as unknown as Request);
    expect(oidcStrategy.fail).toHaveBeenCalledWith(401);
    expect(oidcStrategy.success).not.toHaveBeenCalled();
});

test('authenticate should reject malformed Authorization headers containing Bearer with 401', () => {
    oidcStrategy.authenticate({
        isAuthenticated: () => false,
        headers: {
            authorization: 'X Bearer eyJhbGciOiJSUzI1NiJ9.oidc-access-token',
        },
        originalUrl: '/api/containers',
    } as unknown as Request);
    expect(oidcStrategy.fail).toHaveBeenCalledWith(401);
    expect(oidcStrategy.success).not.toHaveBeenCalled();
});
