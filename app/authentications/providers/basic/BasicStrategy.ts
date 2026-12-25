import { Strategy } from 'passport';
import { type Request } from 'express';

export interface BasicStrategyOptions {
    passReqToCallback?: boolean;
}

export type BasicVerifyDone = (
    err: unknown,
    user?: Express.User | false,
) => void;

export type BasicVerifyFunction = (
    userid: string,
    password: string,
    done: BasicVerifyDone,
) => void;

export type BasicVerifyFunctionWithRequest = (
    req: Request,
    userid: string,
    password: string,
    done: BasicVerifyDone,
) => void;

/**
 * HTTP Basic Strategy including Session support and RFC 7617 compliant password parsing.
 */
class BasicStrategy extends Strategy {
    public name = 'basic';
    private _verify: BasicVerifyFunction | BasicVerifyFunctionWithRequest;
    private _passReqToCallback: boolean;

    constructor(verify: BasicVerifyFunction);
    constructor(
        options: BasicStrategyOptions,
        verify: BasicVerifyFunction | BasicVerifyFunctionWithRequest,
    );
    constructor(
        optionsOrVerify: BasicStrategyOptions | BasicVerifyFunction,
        verify?: BasicVerifyFunction | BasicVerifyFunctionWithRequest,
    ) {
        super();
        if (typeof optionsOrVerify === 'function') {
            this._verify = optionsOrVerify;
            this._passReqToCallback = false;
        } else {
            if (!verify) {
                throw new TypeError('BasicStrategy requires a verify callback');
            }
            this._verify = verify;
            this._passReqToCallback = Boolean(
                optionsOrVerify?.passReqToCallback,
            );
        }
    }

    authenticate(req: Request): void {
        // Already authenticated (thanks to session) => ok
        if (req.isAuthenticated && req.isAuthenticated()) {
            return this.success(req.user);
        }

        const headers = req.headers as
            Record<string, string | string[] | undefined> | undefined;
        const rawAuth = headers
            ? headers.authorization || headers.Authorization
            : undefined;
        const authorization = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
        if (!authorization) {
            return this.fail(this._challenge());
        }

        const parts = authorization.split(' ');
        if (parts.length < 2) {
            return this.fail(400);
        }

        const scheme = parts[0];
        if (!/^Basic$/i.test(scheme)) {
            return this.fail(this._challenge());
        }

        const credentials = Buffer.from(parts[1], 'base64').toString('utf8');
        const colonIndex = credentials.indexOf(':');
        if (colonIndex === -1) {
            return this.fail(400);
        }

        const userid = credentials.slice(0, colonIndex);
        const password = credentials.slice(colonIndex + 1);

        if (!userid || !password) {
            return this.fail(this._challenge());
        }

        const verified: BasicVerifyDone = (err, user) => {
            if (err) {
                return this.error(err);
            }
            if (!user) {
                return this.fail(this._challenge());
            }
            this.success(user);
        };

        if (this._passReqToCallback) {
            (this._verify as BasicVerifyFunctionWithRequest)(
                req,
                userid,
                password,
                verified,
            );
        } else {
            (this._verify as BasicVerifyFunction)(userid, password, verified);
        }
    }

    /**
     * Override challenge to avoid browser popup on 401 errors.
     * @returns {number}
     * @private
     */
    _challenge(): number {
        return 401;
    }
}

export default BasicStrategy;
