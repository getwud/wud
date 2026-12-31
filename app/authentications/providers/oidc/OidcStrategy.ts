import { Strategy } from 'passport';
import { Logger } from 'pino';
import { Request } from 'express';

class OidcStrategy extends Strategy {
    private log: Logger;

    /**
     * Constructor.
     */
    constructor(log: Logger) {
        super();
        this.log = log;
    }

    /**
     * Authenticate method.
     * OIDC authentication is strictly session-based via the interactive
     * authorization code flow; Bearer access tokens are not accepted here.
     * @param req
     */
    authenticate(req: Request) {
        // Already authenticated (thanks to session) => ok
        if (req.isAuthenticated()) {
            this.success(req.user);
        } else {
            this.log.debug(
                `No authenticated OIDC session found in the request ${req.originalUrl}`,
            );
            this.fail(401);
        }
    }
}

export default OidcStrategy;
