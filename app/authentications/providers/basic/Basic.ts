import BasicStrategy, { type BasicVerifyDone } from './BasicStrategy';
import Authentication, { type StrategyDescription } from '../Authentication';
import { type ComponentConfiguration } from '../../../registry/Component';
import { getUserByUsername, verifyPassword } from '../../../store/user';
import log from '../../../log';

export interface BasicConfiguration extends ComponentConfiguration {
    user?: string;
    hash?: string;
}

/**
 * Local / Basic authentication backed by database.
 */
class Basic extends Authentication {
    public configuration: BasicConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            user: this.joi.string().optional(),
            hash: this.joi.string().optional(),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): BasicConfiguration {
        return {
            user: this.configuration.user,
            hash: this.configuration.hash
                ? Basic.mask(this.configuration.hash)
                : undefined,
        };
    }

    /**
     * Return passport strategy.
     */
    getStrategy(): BasicStrategy {
        return new BasicStrategy((user, pass, done) =>
            this.authenticate(user, pass, done),
        );
    }

    getStrategyDescription(): StrategyDescription {
        return {
            type: 'basic',
            name: 'Login',
        };
    }

    async authenticate(
        user: string,
        pass: string,
        done: BasicVerifyDone,
    ): Promise<void> {
        if (!user || !pass) {
            done(null, false);
            return;
        }

        try {
            const dbUser = await getUserByUsername(user);
            if (
                dbUser &&
                dbUser.provider === 'local' &&
                dbUser.passwordHash &&
                (await verifyPassword(pass, dbUser.passwordHash))
            ) {
                done(null, {
                    id: dbUser.id,
                    username: dbUser.username,
                    role: dbUser.role,
                    provider: dbUser.provider,
                    preferences: dbUser.preferences,
                });
            } else {
                done(null, false);
            }
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            log.warn(
                `Error during local authentication for '${user}': ${message}`,
            );
            done(null, false);
        }
    }
}

export default Basic;
