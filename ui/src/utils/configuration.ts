export interface ConfigurationParam {
  key: string;
  value: unknown;
}

export function flattenConfiguration(
  configObj: unknown,
  prefix = "",
): ConfigurationParam[] {
  if (!configObj || typeof configObj !== "object" || Array.isArray(configObj)) {
    return [];
  }
  const record = configObj as Record<string, unknown>;
  const items: ConfigurationParam[] = [];
  for (const key of Object.keys(record)) {
    const val = record[key];
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (val !== null && typeof val === "object" && !Array.isArray(val)) {
      if (Object.keys(val).length === 0) {
        items.push({ key: fullKey, value: null });
      } else {
        items.push(...flattenConfiguration(val, fullKey));
      }
    } else {
      items.push({ key: fullKey, value: val });
    }
  }
  return items.sort((a, b) => a.key.localeCompare(b.key));
}
