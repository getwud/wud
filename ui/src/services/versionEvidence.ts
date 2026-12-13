type Role = "installed" | "available";

interface Identity {
  registry: string;
  repository: string;
  os: string;
  architecture: string;
  variant?: string;
  manifest: string;
  config: string;
}

interface BuildMetadata {
  provider: "immutable_image_config";
  source: string;
  revision: string;
  created: string;
  manifest: string;
  config: string;
  component?: string;
  componentVersion?: string;
}

interface DevelopmentVersion {
  version: string;
  releaseTag: string;
  branch: string;
  source: string;
  revision: string;
  verifiedAt: number;
}

interface EvidenceBase {
  installedImageId?: string;
  reference: string;
  identity: Identity;
  verifiedAt: number;
}

type Evidence =
  | (EvidenceBase & {
      kind: "release_alias";
      version: string;
      releaseTag: string;
      imageTag: string;
    })
  | (EvidenceBase & {
      kind: "build";
      metadata: BuildMetadata;
      development?: DevelopmentVersion;
    });

interface EvidenceContainer {
  image?: {
    id?: string;
    registry?: { url?: string };
    name?: string;
    tag?: { value?: string };
    digest?: { value?: string; repo?: string };
    architecture?: string;
    os?: string;
    variant?: string;
    upstream?: unknown;
  };
  result?: {
    tag?: string;
    digest?: string;
  };
  updateAvailable?: boolean;
  isSnoozed?: boolean;
  error?: unknown;
  updateKind?: {
    kind?: string;
    remoteValue?: string;
  };
  versionEvidence?: Partial<Record<Role, Evidence>> & {
    channel?: string;
  };
}

const digest = (value: unknown): value is string =>
  typeof value === "string" &&
  /^sha256:[0-9a-f]{64}$/.test(value);

const revision = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{40}$/.test(value);

const numericVersion = (value: unknown): value is string =>
  typeof value === "string" &&
  /^(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2,3}$/.test(
    value,
  );

function fresh(value: unknown, ttl: number): boolean {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return false;
  }

  const age = Date.now() - value;

  return age >= -5000 && age < ttl;
}

function validMetadata(
  metadata: BuildMetadata,
  identity: Identity,
): boolean {
  if (
    !metadata ||
    metadata.provider !== "immutable_image_config" ||
    metadata.manifest !== identity.manifest ||
    metadata.config !== identity.config ||
    !revision(metadata.revision) ||
    typeof metadata.source !== "string" ||
    !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(
      metadata.source,
    ) ||
    typeof metadata.created !== "string" ||
    metadata.created.length > 40 ||
    !metadata.created.endsWith("Z") ||
    !Number.isFinite(Date.parse(metadata.created))
  ) {
    return false;
  }

  if (metadata.component !== undefined) {
    return (
      metadata.component === "HAProxy" &&
      numericVersion(metadata.componentVersion)
    );
  }

  return metadata.componentVersion === undefined;
}

export function versionEvidence(
  input: unknown,
  role: Role,
): Evidence | undefined {
  const container = input as EvidenceContainer | null | undefined;

  const image = container?.image;
  const proof = container?.versionEvidence?.[role];
  const identity = proof?.identity;

  if (
    !container ||
    !image ||
    !image.tag?.value ||
    container.versionEvidence?.channel !== image.tag.value ||
    !proof ||
    !identity ||
    image.upstream ||
    container.error ||
    !digest(proof.reference) ||
    !digest(identity.manifest) ||
    !digest(identity.config) ||
    !fresh(proof.verifiedAt, 7 * 86400000) ||
    !identity.registry ||
    identity.registry !== image.registry?.url ||
    !identity.repository ||
    identity.repository !== image.name ||
    !identity.os ||
    identity.os !== image.os ||
    !identity.architecture ||
    identity.architecture !== image.architecture ||
    (identity.variant ?? "") !== (image.variant ?? "")
  ) {
    return undefined;
  }

  if (role === "installed") {
    const reference = digest(image.digest?.value)
      ? image.digest?.value
      : image.digest?.repo;

    if (
      proof.reference !== reference ||
      !digest(image.id) ||
      proof.installedImageId !== image.id
    ) {
      return undefined;
    }
  } else if (
    container.updateAvailable !== true ||
    container.isSnoozed ||
    container.updateKind?.kind !== "digest" ||
    container.updateKind.remoteValue !== proof.reference ||
    container.result?.digest !== proof.reference ||
    container.result?.tag !== image.tag?.value
  ) {
    return undefined;
  }

  if (proof.kind === "release_alias") {
    if (
      !numericVersion(proof.version) ||
      typeof proof.releaseTag !== "string" ||
      proof.releaseTag.replace(/^v/, "") !== proof.version ||
      ![proof.releaseTag, proof.version].includes(proof.imageTag)
    ) {
      return undefined;
    }

    return proof;
  }

  if (
    proof.kind === "build" &&
    validMetadata(proof.metadata, identity)
  ) {
    return proof;
  }

  return undefined;
}

function developmentLabel(
  proof: Extract<Evidence, { kind: "build" }>,
): string | undefined {
  const development = proof.development;

  if (
    !development ||
    proof.metadata.component ||
    proof.metadata.source !== "https://github.com/passteque/gluetun" ||
    development.revision !== proof.metadata.revision ||
    development.branch !== "master" ||
    !fresh(development.verifiedAt, 6 * 3600000) ||
    typeof development.version !== "string" ||
    !/^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}-dev$/.test(
      development.version,
    ) ||
    typeof development.releaseTag !== "string" ||
    !/^v[0-9]+\.[0-9]+\.[0-9]+-rc[0-9]+$/.test(
      development.releaseTag,
    ) ||
    development.source !==
      `${proof.metadata.source}/releases/tag/${development.releaseTag}`
  ) {
    return undefined;
  }

  const target = development.version
    .replace(/-dev$/, "")
    .split(".")
    .map(Number);

  const previous = development.releaseTag
    .slice(1)
    .split("-rc")[0]
    .split(".")
    .map(Number);

  const index = target.findIndex(
    (part, position) => part !== previous[position],
  );

  return index >= 0 && target[index] > previous[index]
    ? development.version
    : undefined;
}

export function resolvedVersion(
  container: unknown,
  role: Role,
): string | undefined {
  const proof = versionEvidence(container, role);

  if (!proof) return undefined;

  if (proof.kind === "release_alias") {
    return proof.version;
  }

  const metadata = proof.metadata;

  if (metadata.component) {
    return `${metadata.component} ${metadata.componentVersion}`;
  }

  const commit = metadata.revision.slice(0, 7);
  const development = developmentLabel(proof);

  return development
    ? `${development} · ${commit}`
    : `build ${commit}`;
}

export function resolvedVersionDetails(
  container: unknown,
  role: Role,
) {
  const proof = versionEvidence(container, role);
  const label = resolvedVersion(container, role);

  if (!proof || !label) return undefined;

  if (proof.kind === "release_alias") {
    return {
      title: "Verified release version",
      label,
      releaseTag: proof.releaseTag,
      revision: undefined,
      created: undefined,
    };
  }

  return {
    title: proof.metadata.component
      ? "Verified component version"
      : developmentLabel(proof)
        ? "Verified development build"
        : "Verified source build",
    label,
    releaseTag: undefined,
    revision: proof.metadata.revision,
    created: proof.metadata.created,
  };
}
