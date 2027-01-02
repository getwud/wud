import {
  formatCurrentVersion,
  formatDialogCurrentVersion,
  formatNewVersion,
  formatSnoozedVersion,
  isDistinctVersion,
  normalizeVersion,
} from "@/services/version";

describe("services/version", () => {
  describe("normalizeVersion", () => {
    it("trims, lowercases, and strips leading v before digits", () => {
      expect(normalizeVersion("  v3.2.0  ")).toBe("3.2.0");
      expect(normalizeVersion("V2026.11.2")).toBe("2026.11.2");
      expect(normalizeVersion("3.2.0-ALPINE")).toBe("3.2.0-alpine");
      expect(normalizeVersion("v1.0.0-rc1")).toBe("1.0.0-rc1");
    });

    it("does not strip leading v when not followed by a digit", () => {
      expect(normalizeVersion("vault")).toBe("vault");
      expect(normalizeVersion("vnext")).toBe("vnext");
    });

    it("handles null, undefined, and whitespace-only values", () => {
      expect(normalizeVersion(undefined)).toBe("");
      expect(normalizeVersion(null)).toBe("");
      expect(normalizeVersion("")).toBe("");
      expect(normalizeVersion("   ")).toBe("");
    });
  });

  describe("isDistinctVersion", () => {
    it("returns false for empty, whitespace, null, or undefined versions", () => {
      expect(isDistinctVersion(undefined, "stable")).toBe(false);
      expect(isDistinctVersion(null, "stable")).toBe(false);
      expect(isDistinctVersion("", "stable")).toBe(false);
      expect(isDistinctVersion("   ", "stable")).toBe(false);
    });

    it("returns true when tag is empty, null, or undefined", () => {
      expect(isDistinctVersion("2026.11.2", undefined)).toBe(true);
      expect(isDistinctVersion("2026.11.2", null)).toBe(true);
      expect(isDistinctVersion("2026.11.2", "")).toBe(true);
      expect(isDistinctVersion("2026.11.2", "   ")).toBe(true);
    });

    it("deduplicates exact matches and v-prefix differences", () => {
      expect(isDistinctVersion("2026.11.2", "2026.11.2")).toBe(false);
      expect(isDistinctVersion("v3.2.0", "3.2.0")).toBe(false);
      expect(isDistinctVersion("3.2.0", "v3.2.0")).toBe(false);
      expect(isDistinctVersion("V3.2.0", "v3.2.0")).toBe(false);
      expect(isDistinctVersion("  3.2.0  ", "3.2.0")).toBe(false);
    });

    it("deduplicates meaningless floating OCI labels matching the tag", () => {
      expect(isDistinctVersion("latest", "latest")).toBe(false);
      expect(isDistinctVersion("stable", "stable")).toBe(false);
      expect(isDistinctVersion("STABLE", "stable")).toBe(false);
    });

    it("deduplicates flavor tags when tag starts with version + separator (-, _, +)", () => {
      expect(isDistinctVersion("3.2.0", "3.2.0-alpine")).toBe(false);
      expect(isDistinctVersion("v3.2.0", "3.2.0-alpine")).toBe(false);
      expect(isDistinctVersion("3.2.0", "v3.2.0-alpine")).toBe(false);
      expect(isDistinctVersion("3.2.0", "3.2.0_bookworm")).toBe(false);
      expect(isDistinctVersion("3.2.0", "3.2.0+build1")).toBe(false);
    });

    it("keeps versions that add specificity beyond a floating or partial tag", () => {
      expect(isDistinctVersion("2026.11.2", "stable")).toBe(true);
      expect(isDistinctVersion("1.2.3", "latest")).toBe(true);
      expect(isDistinctVersion("16.4.2", "16-alpine")).toBe(true);
      expect(isDistinctVersion("1.20.0", "1.2")).toBe(true);
      expect(isDistinctVersion("1.2", "1.20.0")).toBe(true);
    });
  });

  describe("formatCurrentVersion", () => {
    it("returns tag as primary and distinct OCI version as secondary", () => {
      expect(
        formatCurrentVersion({
          image: { tag: { value: "stable" }, version: "2026.11.2" },
        }),
      ).toEqual({
        primary: "stable",
        secondary: "2026.11.2",
        inlineLabel: "stable (2026.11.2)",
      });
    });

    it("omits secondary when OCI version matches or duplicates tag", () => {
      expect(
        formatCurrentVersion({
          image: { tag: { value: "v3.2.0" }, version: "3.2.0" },
        }),
      ).toEqual({
        primary: "v3.2.0",
        secondary: undefined,
        inlineLabel: "v3.2.0",
      });

      expect(
        formatCurrentVersion({
          image: { tag: { value: "3.2.0-alpine" }, version: "3.2.0" },
        }),
      ).toEqual({
        primary: "3.2.0-alpine",
        secondary: undefined,
        inlineLabel: "3.2.0-alpine",
      });
    });

    it("handles missing, null, and whitespace-only values", () => {
      expect(formatCurrentVersion(undefined)).toEqual({
        primary: "",
        secondary: undefined,
        inlineLabel: "",
      });
      expect(
        formatCurrentVersion({
          image: { tag: { value: "latest" }, version: "   " },
        }),
      ).toEqual({
        primary: "latest",
        secondary: undefined,
        inlineLabel: "latest",
      });
      expect(
        formatCurrentVersion({
          image: { tag: { value: "" }, version: "1.2.3" },
        }),
      ).toEqual({
        primary: "",
        secondary: "1.2.3",
        inlineLabel: "1.2.3",
      });
    });
  });

  describe("formatDialogCurrentVersion", () => {
    it("returns unknown when container is null, undefined, or has no version info", () => {
      expect(formatDialogCurrentVersion(undefined)).toEqual({
        label: "unknown",
        tooltip: undefined,
      });
      expect(formatDialogCurrentVersion(null)).toEqual({
        label: "unknown",
        tooltip: undefined,
      });
      expect(formatDialogCurrentVersion({})).toEqual({
        label: "unknown",
        tooltip: undefined,
      });
    });

    it("returns tag and optional OCI version tooltip", () => {
      expect(
        formatDialogCurrentVersion({
          image: { tag: { value: "1.24.0" } },
        }),
      ).toEqual({
        label: "1.24.0",
        tooltip: undefined,
      });

      expect(
        formatDialogCurrentVersion({
          image: { tag: { value: "stable" }, version: "2026.11.2" },
        }),
      ).toEqual({
        label: "stable (2026.11.2)",
        tooltip: "Version: 2026.11.2",
      });
    });

    it("falls back to updateKind.localValue when tag and version are absent", () => {
      expect(
        formatDialogCurrentVersion({
          updateKind: { kind: "tag", localValue: "2.0.0" },
        }),
      ).toEqual({
        label: "2.0.0",
        tooltip: undefined,
      });
    });

    it("shortens digest localValue and exposes full digest as tooltip", () => {
      const fullDigest = "sha256:11112222333344445555";
      expect(
        formatDialogCurrentVersion({
          image: { tag: { value: "" } },
          updateKind: { kind: "digest", localValue: fullDigest },
        }),
      ).toEqual({
        label: "sha256:11112222",
        tooltip: fullDigest,
      });

      const customShort = vi.fn((v: string, len: number) => `${v.substring(0, len)}...`);
      expect(
        formatDialogCurrentVersion(
          {
            image: { tag: { value: "" } },
            updateKind: { kind: "digest", localValue: fullDigest },
          },
          { short: customShort },
        ),
      ).toEqual({
        label: "sha256:11112222...",
        tooltip: fullDigest,
      });
      expect(customShort).toHaveBeenCalledWith(fullDigest, 15);
    });
  });

  describe("formatNewVersion", () => {
    const fullDigest =
      "sha256:9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c";

    it("returns unknown for null/undefined containers", () => {
      expect(formatNewVersion(undefined)).toEqual({
        primary: "unknown",
        secondary: undefined,
        inlineLabel: "unknown",
        copyValue: "unknown",
        isRebuild: false,
        isDigest: false,
      });
    });

    it("formats floating tag digest release bump with OCI version as primary and short digest as secondary", () => {
      const formatted = formatNewVersion({
        image: { tag: { value: "stable" }, version: "2026.11.2" },
        result: { version: "2026.11.3", digest: fullDigest },
        updateKind: {
          kind: "digest",
          localValue: "sha256:1111222233334444",
          remoteValue: fullDigest,
          semverDiff: "patch",
        },
      });

      expect(formatted).toEqual({
        primary: "2026.11.3",
        secondary: "sha256:9b8c7d6e",
        inlineLabel: "2026.11.3",
        copyValue: "2026.11.3",
        isRebuild: false,
        isDigest: true,
        fullDigest,
        tooltip: `2026.11.3 (${fullDigest})`,
      });
    });

    it("detects digest rebuild via semverDiff === 'rebuild'", () => {
      const formatted = formatNewVersion({
        image: { tag: { value: "stable" }, version: "2026.11.2" },
        result: { version: "2026.11.2", digest: fullDigest },
        updateKind: {
          kind: "digest",
          remoteValue: fullDigest,
          semverDiff: "rebuild",
        },
      });

      expect(formatted).toEqual({
        primary: "2026.11.2",
        secondary: "rebuild · sha256:9b8c7d6e",
        inlineLabel: "2026.11.2 (rebuild)",
        copyValue: "2026.11.2",
        isRebuild: true,
        isDigest: true,
        fullDigest,
        tooltip: `Same version rebuilt (${fullDigest})`,
      });
    });

    it.each(["unknown", "patch", "same"])(
      "respects an explicit digest classification of %s even when versions match",
      (semverDiff) => {
        const formatted = formatNewVersion({
          image: { tag: { value: "stable" }, version: "nightly" },
          result: { version: "nightly", digest: fullDigest },
          updateKind: { kind: "digest", semverDiff },
        });

        expect(formatted.isRebuild).toBe(false);
        expect(formatted.inlineLabel).toBe("nightly");
        expect(formatted.secondary).toBe("sha256:9b8c7d6e");
        expect(formatted.tooltip).toBe(`nightly (${fullDigest})`);
      },
    );

    it("detects digest rebuild when normalized local and remote OCI versions match", () => {
      const formatted = formatNewVersion({
        image: { tag: { value: "latest" }, version: "v1.4.0" },
        result: { version: "1.4.0", digest: fullDigest },
        updateKind: { kind: "digest", remoteValue: fullDigest },
      });

      expect(formatted.isRebuild).toBe(true);
      expect(formatted.primary).toBe("1.4.0");
      expect(formatted.secondary).toBe("rebuild · sha256:9b8c7d6e");
      expect(formatted.inlineLabel).toBe("1.4.0 (rebuild)");
    });

    it("handles asymmetric versions (local missing, remote present)", () => {
      const formatted = formatNewVersion({
        image: { tag: { value: "stable" } },
        result: { version: "2026.11.3", digest: fullDigest },
        updateKind: { kind: "digest", remoteValue: fullDigest },
      });

      expect(formatted.isRebuild).toBe(false);
      expect(formatted.primary).toBe("2026.11.3");
      expect(formatted.secondary).toBe("sha256:9b8c7d6e");
    });

    it("falls back to short digest when remote OCI version is missing (even if local version exists)", () => {
      const formatted = formatNewVersion({
        image: { tag: { value: "stable" }, version: "2026.11.2" },
        result: { digest: fullDigest },
        updateKind: { kind: "digest", remoteValue: fullDigest },
      });

      expect(formatted).toEqual({
        primary: "sha256:9b8c7d6e",
        secondary: undefined,
        inlineLabel: "sha256:9b8c7d6e",
        copyValue: "sha256:9b8c7d6e",
        isRebuild: false,
        isDigest: true,
        fullDigest,
        tooltip: fullDigest,
      });
    });

    it("falls back to short digest when remote OCI version is a meaningless floating label matching the tag", () => {
      const formatted = formatNewVersion({
        image: { tag: { value: "latest" }, version: "latest" },
        result: { version: "latest", digest: fullDigest },
        updateKind: { kind: "digest", remoteValue: fullDigest },
      });

      expect(formatted.primary).toBe("sha256:9b8c7d6e");
      expect(formatted.secondary).toBeUndefined();
      expect(formatted.inlineLabel).toBe("sha256:9b8c7d6e");
    });

    it("handles digest updates when updateKind is omitted and only result.digest is set", () => {
      const formatted = formatNewVersion({
        image: { tag: { value: "stable" } },
        result: { digest: fullDigest, version: "2026.12.0" },
      });

      expect(formatted.isDigest).toBe(true);
      expect(formatted.primary).toBe("2026.12.0");
      expect(formatted.secondary).toBe("sha256:9b8c7d6e");
    });

    it("keeps tag updates on tag alone with distinct result.version in tooltip only", () => {
      const formatted = formatNewVersion({
        image: { tag: { value: "16-alpine" }, version: "16.4.2" },
        result: { tag: "17-alpine", version: "17.2.0" },
        updateKind: {
          kind: "tag",
          localValue: "16-alpine",
          remoteValue: "17-alpine",
          semverDiff: "major",
        },
      });

      expect(formatted).toEqual({
        primary: "17-alpine",
        secondary: undefined,
        inlineLabel: "17-alpine",
        copyValue: "17-alpine",
        isRebuild: false,
        isDigest: false,
        tooltip: "Version: 17.2.0",
        versionTooltip: "Version: 17.2.0",
      });
    });

    it("omits versionTooltip on tag updates when result.version duplicates the target tag", () => {
      const formatted = formatNewVersion({
        image: { tag: { value: "v3.2.0" }, version: "3.2.0" },
        result: { tag: "v3.3.1", version: "3.3.1" },
        updateKind: { kind: "tag", remoteValue: "v3.3.1" },
      });

      expect(formatted.primary).toBe("v3.3.1");
      expect(formatted.secondary).toBeUndefined();
      expect(formatted.versionTooltip).toBeUndefined();
      expect(formatted.tooltip).toBeUndefined();
    });

    it("omits versionTooltip on tag updates when result.version matches image.version (exact or normalized)", () => {
      const exact = formatNewVersion({
        image: { tag: { value: "3.3.3.1" }, version: "26.04" },
        result: { tag: "3.4.0.0", version: "26.04" },
        updateKind: {
          kind: "tag",
          localValue: "3.3.3.1",
          remoteValue: "3.4.0.0",
        },
      });

      expect(exact.primary).toBe("3.4.0.0");
      expect(exact.versionTooltip).toBeUndefined();
      expect(exact.tooltip).toBeUndefined();

      const normalized = formatNewVersion({
        image: { tag: { value: "3.3.3.1" }, version: "v26.04" },
        result: { tag: "3.4.0.0", version: "26.04" },
        updateKind: {
          kind: "tag",
          localValue: "3.3.3.1",
          remoteValue: "3.4.0.0",
        },
      });

      expect(normalized.primary).toBe("3.4.0.0");
      expect(normalized.versionTooltip).toBeUndefined();
      expect(normalized.tooltip).toBeUndefined();
    });

    it("keeps versionTooltip on tag updates when image.version is absent and result.version differs from target tag", () => {
      const formatted = formatNewVersion({
        image: { tag: { value: "16-alpine" } },
        result: { tag: "17-alpine", version: "17.2.0" },
        updateKind: {
          kind: "tag",
          localValue: "16-alpine",
          remoteValue: "17-alpine",
          semverDiff: "major",
        },
      });

      expect(formatted.primary).toBe("17-alpine");
      expect(formatted.versionTooltip).toBe("Version: 17.2.0");
      expect(formatted.tooltip).toBe("Version: 17.2.0");
    });

    it("preserves result.created dateTime fallback when no tag or digest is present", () => {
      const customDateTime = vi.fn(() => "2026-11-20 10:00:00");
      const formatted = formatNewVersion(
        {
          image: { created: "2026-11-01T00:00:00Z" },
          result: { created: "2026-11-20T10:00:00Z" },
        },
        15,
        { dateTime: customDateTime },
      );

      expect(customDateTime).toHaveBeenCalledWith("2026-11-20T10:00:00Z");
      expect(formatted.primary).toBe("2026-11-20 10:00:00");
      expect(formatted.secondary).toBeUndefined();
    });

    it("respects custom shortDigestLength and custom short filter", () => {
      const customShort = vi.fn((v: string, len: number) => `${v.substring(0, len)}...`);
      const formatted = formatNewVersion(
        {
          image: { tag: { value: "latest" } },
          result: { digest: fullDigest },
          updateKind: { kind: "digest", remoteValue: fullDigest },
        },
        12,
        { short: customShort },
      );

      expect(customShort).toHaveBeenCalledWith(fullDigest, 12);
      expect(formatted.primary).toBe("sha256:9b8c7...");
    });
  });

  describe("formatSnoozedVersion", () => {
    const fullDigest =
      "sha256:9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c";

    it("returns result.version when snoozedVersion matches result.digest and version is distinct", () => {
      expect(
        formatSnoozedVersion({
          image: { tag: { value: "stable" } },
          result: { digest: fullDigest, version: "2026.11.3" },
          snoozedVersion: fullDigest,
        }),
      ).toEqual({
        label: "2026.11.3",
        fullValue: fullDigest,
        isShortened: true,
      });
    });

    it("shortens raw digest snoozedVersion when no distinct result.version is available", () => {
      expect(
        formatSnoozedVersion({
          image: { tag: { value: "latest" } },
          result: { digest: fullDigest },
          snoozedVersion: fullDigest,
        }),
      ).toEqual({
        label: "sha256:9b8c7d6e",
        fullValue: fullDigest,
        isShortened: true,
      });
    });

    it("shortens raw digest snoozedVersion when result.version matches tag", () => {
      expect(
        formatSnoozedVersion({
          image: { tag: { value: "latest" } },
          result: { digest: fullDigest, version: "latest" },
          snoozedVersion: fullDigest,
        }),
      ).toEqual({
        label: "sha256:9b8c7d6e",
        fullValue: fullDigest,
        isShortened: true,
      });
    });

    it("returns non-digest snoozedVersion as-is", () => {
      expect(
        formatSnoozedVersion({
          image: { tag: { value: "1.0.0" } },
          snoozedVersion: "2.0.0",
        }),
      ).toEqual({
        label: "2.0.0",
        fullValue: "2.0.0",
        isShortened: false,
      });
    });

    it("handles missing or empty snoozedVersion", () => {
      expect(formatSnoozedVersion(undefined)).toEqual({
        label: "",
        fullValue: "",
        isShortened: false,
      });
      expect(formatSnoozedVersion({ snoozedVersion: "   " })).toEqual({
        label: "",
        fullValue: "",
        isShortened: false,
      });
    });
  });
});
