import { cronExpressionSchema } from './cron';

describe('cronExpressionSchema', () => {
    const schema = cronExpressionSchema();

    test.each([
        '0 * * * *',
        '*/5 * * * *',
        '0 0 * * * *',
        '0 0 1 1 *',
        '@hourly',
    ])('accepts valid cron expression "%s"', (expr) => {
        const result = schema.validate(expr);
        expect(result.error).toBeUndefined();
        expect(result.value).toBe(expr);
    });

    test.each([
        'invalid',
        '* * * *',
        '* * * * * * *',
        '60 * * * *',
        '0 24 * * *',
    ])('rejects invalid cron expression "%s"', (expr) => {
        const result = schema.validate(expr);
        expect(result.error).toBeDefined();
        expect(result.error?.message).toContain(
            'must be a valid cron expression',
        );
    });
});
