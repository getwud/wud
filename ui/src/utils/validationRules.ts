export type ValidationRule<T = unknown> = (value: T) => true | string;

export function requiredRule(message = "Required field"): ValidationRule {
  return (value: unknown) => Boolean(value) || message;
}

export function minLengthRule(
  min = 6,
  message = `Minimum ${min} characters`,
): ValidationRule<string> {
  return (value: string) => !value || value.length >= min || message;
}
