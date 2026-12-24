import Joi from 'joi';
import cron from 'node-cron';

/**
 * Joi string schema validating cron expressions via node-cron.
 */
export function cronExpressionSchema(): Joi.StringSchema {
    return Joi.string()
        .custom((value: string, helpers: Joi.CustomHelpers) => {
            if (!cron.validate(value)) {
                return helpers.error('string.cron', { value });
            }
            return value;
        }, 'cron expression validation')
        .messages({
            'string.cron': '{{#label}} must be a valid cron expression',
        });
}
