const LABELS = {
  identical_platform_image: "Identical platform image",
  application_update: "Application update",
  dependency_update: "Dependency update",
  application_and_dependency_update: "Application and dependency update",
  security_update: "Security update",
  unverified: "Unverified update",
} as const;

type ClassificationKind = keyof typeof LABELS;

interface PackageChange {
  package: string;
  type: string;
  before: string | null;
  after: string | null;
}

interface SecurityFix {
  cve: string;
  package: string;
  binaryPackages: string[];
  ecosystem: string;
  before: string;
  after: string;
  fixed: string;
  advisory: string;
  url: string;
}

interface Classification {
  status: "awaiting_evidence" | "assessed";
  installedReference: string;
  availableReference: string;
  classification?: ClassificationKind;
  meaningful: boolean | null;
  reason?: string;
  applicationChanged?: boolean | null;
  primaryClassification?: string;
  primaryReason?: string;
  changes?: PackageChange[];
  baseEvidence?: {
    repository: string;
    installedManifest: string;
    availableManifest: string;
    installedInheritedLayers: number;
    availableInheritedLayers: number;
    changed: boolean;
  };
  securityEvidence?: {
    status: "confirmed" | "no_matches" | "incomplete";
    count: number;
    assessed: number;
    incomplete: number;
    fixes: SecurityFix[];
  };
}

interface EvidenceContainer {
  image?: {
    id?: string;
    tag?: { value?: string };
    digest?: { value?: string; repo?: string };
    upstream?: unknown;
  };
  result?: {
    digest?: string;
    tag?: string;
  };
  updateAvailable?: boolean;
  isSnoozed?: boolean;
  error?: unknown;
  updateKind?: {
    kind?: string;
    remoteValue?: string;
  };
  updateClassification?: Classification;
}

const digest = (value: unknown): value is string =>
  typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);

/**
 * Display-only evidence. Never use this service to change
 * updateAvailable, permissions, or automatic update actions.
 */
export function updateClassification(input: unknown) {
  const container = input as EvidenceContainer | null | undefined;
  const image = container?.image;
  const proof = container?.updateClassification;

  const installedReference = digest(image?.digest?.value)
    ? image?.digest?.value
    : image?.digest?.repo;

  if (
    !container ||
    !image ||
    !proof ||
    !digest(image.id) ||
    image.upstream ||
    container.error ||
    container.isSnoozed ||
    container.updateAvailable !== true ||
    container.updateKind?.kind !== "digest" ||
    !digest(installedReference) ||
    !digest(proof.availableReference) ||
    proof.installedReference !== installedReference ||
    proof.availableReference !== container.result?.digest ||
    proof.availableReference !== container.updateKind.remoteValue ||
    !image.tag?.value ||
    container.result?.tag !== image.tag.value
  ) {
    return undefined;
  }

  if (proof.status === "awaiting_evidence") {
    return proof.meaningful === null
      ? {
          label: "Awaiting evidence",
          color: "info",
          reason: "Classification evidence is not yet available.",
          changes: [] as PackageChange[],
          base: undefined,
          security: undefined,
        }
      : undefined;
  }

  if (
    proof.status !== "assessed" ||
    !proof.classification ||
    !Object.prototype.hasOwnProperty.call(LABELS, proof.classification) ||
    typeof proof.reason !== "string" ||
    !Array.isArray(proof.changes)
  ) {
    return undefined;
  }

  const expectedMeaningful =
    proof.classification === "unverified"
      ? null
      : proof.classification === "identical_platform_image"
        ? false
        : true;

  if (proof.meaningful !== expectedMeaningful) {
    return undefined;
  }

  const security = proof.securityEvidence;

  if (
    proof.classification === "security_update" &&
    (!security ||
      !Number.isInteger(security.count) ||
      security.count <= 0 ||
      !Array.isArray(security.fixes))
  ) {
    return undefined;
  }

  return {
    label: LABELS[proof.classification],
    color:
      proof.classification === "security_update"
        ? "warning"
        : proof.meaningful === null
          ? "info"
          : proof.meaningful
            ? "primary"
            : "secondary",
    reason: proof.reason,
    changes: proof.changes,
    base: proof.baseEvidence,
    security,
  };
}

export function securityAdvisoryUrl(advisory: string): string | undefined {
  // Construct the URL ourselves. Do not render arbitrary
  // publisher-provided links as navigable URLs.
  return /^ALPINE-CVE-[0-9]{4}-[0-9]{4,}$/.test(advisory)
    ? `https://osv.dev/vulnerability/${advisory}`
    : undefined;
}
