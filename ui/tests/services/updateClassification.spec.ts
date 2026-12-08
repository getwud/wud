import {
  updateClassification,
  securityAdvisoryUrl,
} from "@/services/updateClassification";

const sha = (value: string) => `sha256:${value.repeat(64)}`;

function fixture() {
  return {
    image: {
      id: sha("a"),
      tag: { value: "latest" },
      digest: { value: sha("1") },
    },
    updateAvailable: true,
    isSnoozed: false,
    updateKind: {
      kind: "digest",
      remoteValue: sha("2"),
    },
    result: {
      tag: "latest",
      digest: sha("2"),
    },
    updateClassification: {
      status: "assessed",
      installedReference: sha("1"),
      availableReference: sha("2"),
      classification: "dependency_update",
      meaningful: true as boolean | null,
      reason: "Verified dependency changes",
      changes: [],
    },
  };
}

describe("Update classification presentation", () => {
  it("accepts evidence for the exact digest candidate", () => {
    expect(updateClassification(fixture())?.label).toBe("Dependency update");
  });

  it("preserves stock presentation without evidence", () => {
    expect(updateClassification({})).toBeUndefined();
    expect(updateClassification(null)).toBeUndefined();
  });

  it("rejects a stale candidate digest", () => {
    const container = fixture();
    container.result.digest = sha("3");

    expect(updateClassification(container)).toBeUndefined();
  });

  it("rejects a changed installed digest", () => {
    const container = fixture();
    container.image.digest.value = sha("3");

    expect(updateClassification(container)).toBeUndefined();
  });

  it("rejects a changed candidate channel", () => {
    const container = fixture();
    container.result.tag = "next";

    expect(updateClassification(container)).toBeUndefined();
  });

  it("rejects tag updates", () => {
    const container = fixture();
    container.updateKind.kind = "tag";

    expect(updateClassification(container)).toBeUndefined();
  });

  it("rejects snoozed or completed updates", () => {
    const container = fixture();
    container.isSnoozed = true;

    expect(updateClassification(container)).toBeUndefined();

    container.isSnoozed = false;
    container.updateAvailable = false;

    expect(updateClassification(container)).toBeUndefined();
  });

  it("distinguishes awaiting evidence from unverified", () => {
    const container = fixture();

    container.updateClassification.status = "awaiting_evidence";
    container.updateClassification.meaningful = null;

    expect(updateClassification(container)?.label).toBe("Awaiting evidence");

    container.updateClassification.status = "assessed";
    container.updateClassification.classification = "unverified";

    expect(updateClassification(container)?.label).toBe("Unverified update");
  });

  it.each([
    ["identical_platform_image", false, "Identical platform image"],
    ["application_update", true, "Application update"],
    ["dependency_update", true, "Dependency update"],
    [
      "application_and_dependency_update",
      true,
      "Application and dependency update",
    ],
    ["unverified", null, "Unverified update"],
  ])("renders consistent classification %s", (kind, meaningful, label) => {
    const container = fixture();

    container.updateClassification.classification = kind as string;
    container.updateClassification.meaningful = meaningful as boolean | null;

    expect(updateClassification(container)?.label).toBe(label);
  });

  it("rejects an inconsistent meaningful flag", () => {
    const container = fixture();

    container.updateClassification.meaningful = false;

    expect(updateClassification(container)).toBeUndefined();
  });

  it("rejects security classification without fix evidence", () => {
    const container = fixture();

    container.updateClassification.classification = "security_update";

    expect(updateClassification(container)).toBeUndefined();
  });

  it("constructs only known HTTPS advisory links", () => {
    expect(securityAdvisoryUrl("ALPINE-CVE-2026-12345")).toBe(
      "https://osv.dev/vulnerability/ALPINE-CVE-2026-12345",
    );

    expect(securityAdvisoryUrl("javascript:alert(1)")).toBeUndefined();
  });
});
