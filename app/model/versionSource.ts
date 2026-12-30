import Joi from 'joi';

export const wudVersionSource = 'wud.version.source';
export const tagSemverSource = 'tag:semver';

const sourceSchema = Joi.string()
    .allow(tagSemverSource)
    .max(128)
    .pattern(
        /^(?:label:[A-Za-z0-9_][A-Za-z0-9_.-]*|env:[A-Za-z_][A-Za-z0-9_]*)$/,
    )
    .required();

export function isVersionSource(source: unknown): source is string {
    return !sourceSchema.validate(source).error;
}

export function isImageVersion(value: unknown): value is string {
    return (
        typeof value === 'string' &&
        value.length <= 64 &&
        (/^v?\d+(?:\.\d+){1,3}_v?\d+(?:\.\d+){1,3}$/.test(value) ||
            /^v?\d+(?:\.\d+){1,3}(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?(?:\+[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?$/.test(
                value,
            ))
    );
}

/** Read a single static image setting. Never return the config or environment. */
export function getImageVersion(
    source: string,
    config?: { Labels?: Record<string, string>; Env?: string[] },
): string | undefined {
    if (!isVersionSource(source)) return undefined;
    const [type, key] = source.split(':');
    let value: string | undefined;
    if (type === 'label') {
        const labels = config?.Labels;
        if (labels && !Array.isArray(labels) && Object.hasOwn(labels, key)) {
            value = labels[key];
        }
    } else if (type === 'env' && Array.isArray(config?.Env)) {
        const prefix = key + '=';
        const matches = config.Env.filter(
            (entry) => typeof entry === 'string' && entry.startsWith(prefix),
        );
        if (matches.length === 1) value = matches[0].slice(prefix.length);
    }
    return isImageVersion(value) ? value : undefined;
}

/** Workload metadata is only a version fallback when no image setting was selected. */
export function workloadVersion(
    source: string | undefined,
    labels?: Record<string, string>,
    fallback?: string,
): string | undefined {
    if (source !== undefined) return undefined;
    const oci = labels?.['org.opencontainers.image.version'];
    if (typeof oci === 'string' && oci.trim()) return oci.trim();
    return typeof fallback === 'string'
        ? fallback.trim() || undefined
        : undefined;
}
