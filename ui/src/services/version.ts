import { dateTime as defaultDateTime, short as defaultShort } from "@/filters";

export interface VersionFilters {
  short?: (value: string, length: number) => string;
  dateTime?: (dateStr: string) => string;
}

export interface VersionContainerLike {
  image?: {
    tag?: {
      value?: string | null;
    } | null;
    version?: string | null;
    created?: string | null;
  } | null;
  result?: {
    tag?: string | null;
    version?: string | null;
    digest?: string | null;
    created?: string | null;
  } | null;
  updateKind?: {
    kind?: string | null;
    localValue?: string | null;
    remoteValue?: string | null;
    semverDiff?: string | null;
  } | null;
  snoozedVersion?: string | null;
}

export interface FormattedCurrentVersion {
  primary: string;
  secondary?: string;
  inlineLabel: string;
}

export interface FormattedDialogCurrentVersion {
  label: string;
  tooltip?: string;
}

export interface FormattedNewVersion {
  primary: string;
  secondary?: string;
  inlineLabel: string;
  copyValue: string;
  isRebuild: boolean;
  isDigest: boolean;
  tooltip?: string;
  fullDigest?: string;
  versionTooltip?: string;
}

export interface FormattedSnoozedVersion {
  label: string;
  fullValue: string;
  isShortened: boolean;
}

const FLAVOR_SEPARATORS = new Set(["-", "_", "+"]);
const DIGEST_PREFIX_REGEX = /^sha(?:256|384|512):/i;

function applyShort(value: string, length: number, filters?: VersionFilters): string {
  if (!value) {
    return "";
  }
  if (filters?.short) {
    return filters.short(value, length);
  }
  return defaultShort(value, length);
}

function applyDateTime(value: string, filters?: VersionFilters): string {
  if (filters?.dateTime) {
    return filters.dateTime(value);
  }
  return defaultDateTime(value);
}

/**
 * Normalize a version or tag string for deduplication comparisons.
 */
export function normalizeVersion(val?: string | null): string {
  if (!val) {
    return "";
  }
  return val.trim().toLowerCase().replace(/^v(?=\d)/, "");
}

/**
 * Returns true if the OCI version carries meaningful information not already
 * conveyed by the image tag.
 */
export function isDistinctVersion(
  version?: string | null,
  tag?: string | null,
): boolean {
  const normVersion = normalizeVersion(version);
  if (!normVersion) {
    return false;
  }

  const normTag = normalizeVersion(tag);
  if (!normTag) {
    return true;
  }

  if (normVersion === normTag) {
    return false;
  }

  if (
    normTag.startsWith(normVersion) &&
    FLAVOR_SEPARATORS.has(normTag.charAt(normVersion.length))
  ) {
    return false;
  }

  return true;
}

/**
 * Format the container's current version (tag + optional distinct OCI version).
 */
export function formatCurrentVersion(
  container?: VersionContainerLike | null,
): FormattedCurrentVersion {
  const primary = container?.image?.tag?.value?.trim() ?? "";
  const rawVersion = container?.image?.version?.trim() || undefined;
  const secondary =
    rawVersion && isDistinctVersion(rawVersion, primary) ? rawVersion : undefined;

  let inlineLabel = primary;
  if (secondary) {
    inlineLabel = primary ? `${primary} (${secondary})` : secondary;
  }

  return {
    primary,
    secondary,
    inlineLabel,
  };
}

/**
 * Format the container's current version for update dialogs, falling back to
 * `updateKind.localValue` (shortened for digests) when no tag or OCI version is set.
 */
export function formatDialogCurrentVersion(
  container?: VersionContainerLike | null,
  filters?: VersionFilters,
  shortDigestLength = 15,
): FormattedDialogCurrentVersion {
  if (!container) {
    return { label: "unknown", tooltip: undefined };
  }

  const formatted = formatCurrentVersion(container);
  let label = "unknown";
  if (formatted.inlineLabel) {
    label = formatted.inlineLabel;
  } else if (container.updateKind?.localValue) {
    label =
      container.updateKind.kind === "digest"
        ? applyShort(container.updateKind.localValue, shortDigestLength, filters)
        : container.updateKind.localValue;
  }

  let tooltip: string | undefined;
  if (formatted.secondary) {
    tooltip = `Version: ${formatted.secondary}`;
  } else if (
    !container.image?.tag?.value &&
    container.updateKind?.kind === "digest" &&
    container.updateKind.localValue
  ) {
    tooltip = container.updateKind.localValue;
  }

  return { label, tooltip };
}

/**
 * Format the container's available update version for table cells, chips, and dialogs.
 */
export function formatNewVersion(
  container?: VersionContainerLike | null,
  shortDigestLength = 15,
  filters?: VersionFilters,
): FormattedNewVersion {
  if (!container) {
    return {
      primary: "unknown",
      secondary: undefined,
      inlineLabel: "unknown",
      copyValue: "unknown",
      isRebuild: false,
      isDigest: false,
    };
  }

  const isDigest =
    container.updateKind?.kind === "digest" ||
    (!container.updateKind?.kind &&
      !container.result?.tag &&
      !container.result?.created &&
      Boolean(container.result?.digest));

  if (isDigest) {
    const rawDigest =
      container.updateKind?.remoteValue?.trim() ||
      container.result?.digest?.trim() ||
      "";
    const shortDigest = rawDigest
      ? applyShort(rawDigest, shortDigestLength, filters)
      : "unknown";
    const fullDigest = rawDigest || undefined;

    const resultVersion = container.result?.version?.trim() || undefined;
    const localVersion = container.image?.version?.trim() || undefined;
    const tag = container.image?.tag?.value?.trim() || undefined;

    if (resultVersion && isDistinctVersion(resultVersion, tag)) {
      const semverDiff = container.updateKind?.semverDiff;
      const isRebuild =
        semverDiff != null
          ? semverDiff === "rebuild"
          : Boolean(localVersion) &&
            normalizeVersion(resultVersion) === normalizeVersion(localVersion);

      if (isRebuild) {
        return {
          primary: resultVersion,
          secondary: rawDigest ? `rebuild · ${shortDigest}` : "rebuild",
          inlineLabel: `${resultVersion} (rebuild)`,
          copyValue: resultVersion,
          isRebuild: true,
          isDigest: true,
          fullDigest,
          tooltip: fullDigest
            ? `Same version rebuilt (${fullDigest})`
            : "Same version rebuilt",
        };
      }

      return {
        primary: resultVersion,
        secondary: rawDigest ? shortDigest : undefined,
        inlineLabel: resultVersion,
        copyValue: resultVersion,
        isRebuild: false,
        isDigest: true,
        fullDigest,
        tooltip: fullDigest ? `${resultVersion} (${fullDigest})` : resultVersion,
      };
    }

    return {
      primary: shortDigest,
      secondary: undefined,
      inlineLabel: shortDigest,
      copyValue: shortDigest,
      isRebuild: container.updateKind?.semverDiff === "rebuild",
      isDigest: true,
      fullDigest,
      tooltip: fullDigest,
    };
  }

  let resolved = "unknown";
  if (
    container.result?.created &&
    container.image?.created !== container.result.created
  ) {
    resolved = applyDateTime(container.result.created, filters);
  }
  if (container.result?.tag) {
    resolved = container.result.tag;
  }
  if (container.updateKind?.remoteValue) {
    resolved = container.updateKind.remoteValue;
  }

  const resultVersion = container.result?.version?.trim() || undefined;
  const localVersion = container.image?.version?.trim() || undefined;
  const isUnchangedVersion =
    Boolean(resultVersion && localVersion) &&
    normalizeVersion(resultVersion) === normalizeVersion(localVersion);
  const versionTooltip =
    resultVersion &&
    isDistinctVersion(resultVersion, resolved) &&
    !isUnchangedVersion
      ? `Version: ${resultVersion}`
      : undefined;

  return {
    primary: resolved,
    secondary: undefined,
    inlineLabel: resolved,
    copyValue: resolved,
    isRebuild: false,
    isDigest: false,
    tooltip: versionTooltip,
    versionTooltip,
  };
}

/**
 * Format a snoozed version for display, turning raw digests into their
 * human-readable OCI version (when matching result.digest) or a shortened digest.
 */
export function formatSnoozedVersion(
  container?: VersionContainerLike | null,
  shortDigestLength = 15,
  filters?: VersionFilters,
): FormattedSnoozedVersion {
  const rawSnoozed = container?.snoozedVersion?.trim() || "";
  if (!rawSnoozed) {
    return {
      label: "",
      fullValue: "",
      isShortened: false,
    };
  }

  const resultDigest = container?.result?.digest?.trim();
  const resultVersion = container?.result?.version?.trim();
  const tag = container?.image?.tag?.value?.trim();

  if (
    resultDigest &&
    rawSnoozed === resultDigest &&
    resultVersion &&
    isDistinctVersion(resultVersion, tag)
  ) {
    return {
      label: resultVersion,
      fullValue: rawSnoozed,
      isShortened: true,
    };
  }

  if (
    DIGEST_PREFIX_REGEX.test(rawSnoozed) &&
    rawSnoozed.length > shortDigestLength
  ) {
    return {
      label: applyShort(rawSnoozed, shortDigestLength, filters),
      fullValue: rawSnoozed,
      isShortened: true,
    };
  }

  return {
    label: rawSnoozed,
    fullValue: rawSnoozed,
    isShortened: false,
  };
}
