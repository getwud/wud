import { minLengthRule, requiredRule } from '@/utils/validationRules';

describe('validationRules utils', () => {
  describe('requiredRule', () => {
    it('validates truthy values and uses default message', () => {
      const rule = requiredRule();
      expect(rule('hello')).toBe(true);
      expect(rule('')).toBe('Required field');
      expect(rule(null)).toBe('Required field');
      expect(rule(undefined)).toBe('Required field');
    });

    it('supports a custom error message', () => {
      const rule = requiredRule('Required');
      expect(rule('')).toBe('Required');
      expect(rule('ok')).toBe(true);
    });
  });

  describe('minLengthRule', () => {
    it('allows empty values and enforces minimum length with default message', () => {
      const rule = minLengthRule();
      expect(rule('')).toBe(true);
      expect(rule('12345')).toBe('Minimum 6 characters');
      expect(rule('123456')).toBe(true);
      expect(rule('1234567')).toBe(true);
    });

    it('supports custom minimum length and custom message', () => {
      const rule = minLengthRule(8);
      expect(rule('short')).toBe('Minimum 8 characters');
      expect(rule('longenough')).toBe(true);

      const customMsgRule = minLengthRule(4, 'Too short');
      expect(customMsgRule('abc')).toBe('Too short');
      expect(customMsgRule('abcd')).toBe(true);
    });
  });
});
