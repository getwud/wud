import { formatNewVersion as formatVerifiedCandidate } from "@/services/version";
import {
  resolvedVersion,
  resolvedVersionDetails,
  versionEvidence,
} from "@/services/versionEvidence";

import {
  formatCurrentVersion,
} from "@/services/version";

const sha = (value: string) =>
  `sha256:${value.repeat(64)}`;

function fixture() {
  const image = {
    id: sha("b"),
    registry: {
      url: "https://registry.example/v2",
    },
    name: "example/application",
    os: "linux",
    architecture: "amd64",
    tag: { value: "latest" },
    digest: { value: sha("a") },
    version: "24.04",
  };

  const identity = {
    registry: image.registry.url,
    repository: image.name,
    os: image.os,
    architecture: image.architecture,
    manifest: sha("a"),
    config: sha("b"),
  };

  return {
    image,
    updateAvailable: true,
    isSnoozed: false,
    updateKind: {
      kind: "digest",
      remoteValue: sha("c"),
    },
    result: {
      tag: "latest",
      digest: sha("c"),
      version: "24.04",
    },
    versionEvidence: {
      channel: "latest",
      installed: {
        installedImageId: image.id,
        kind: "release_alias",
        version: "4.1.12.1122",
        releaseTag: "v4.1.12.1122",
        imageTag: "4.1.12.1122",
        reference: sha("a"),
        identity,
        verifiedAt: Date.now(),
      },
      available: {
        kind: "release_alias",
        version: "4.1.13.1123",
        releaseTag: "4.1.13.1123",
        imageTag: "4.1.13.1123",
        reference: sha("c"),
        identity: {
          ...identity,
          manifest: sha("c"),
          config: sha("d"),
        },
        verifiedAt: Date.now(),
      },
    },
  };
}

describe("Native version evidence", () => {
  it("displays the verified installed release", () => {
    const container = fixture();

    expect(resolvedVersion(container, "installed"))
      .toBe("4.1.12.1122");

    expect(formatCurrentVersion(container).inlineLabel)
      .toBe("latest (4.1.12.1122)");

    expect(container.image.version).toBe("24.04");
  });

  it("independently displays the available release", () => {
    expect(resolvedVersion(fixture(), "available"))
      .toBe("4.1.13.1123");
  });

  it("rejects a changed installed identity", () => {
    const container = fixture();

    container.image.id = sha("f");

    expect(versionEvidence(container, "installed"))
      .toBeUndefined();
  });

  it("rejects a changed candidate digest independently", () => {
    const container = fixture();

    container.result.digest = sha("f");
    container.updateKind.remoteValue = sha("f");

    expect(resolvedVersion(container, "installed"))
      .toBe("4.1.12.1122");

    expect(resolvedVersion(container, "available"))
      .toBeUndefined();
  });

  it("rejects expired evidence", () => {
    const container = fixture();

    container.versionEvidence.installed.verifiedAt -=
      7 * 86400000 + 1;

    expect(resolvedVersion(container, "installed"))
      .toBeUndefined();
  });

  it("rejects a different platform", () => {
    const container = fixture();

    container.image.architecture = "arm64";

    expect(resolvedVersion(container, "installed"))
      .toBeUndefined();
  });

  it("rejects a different registry", () => {
    const container = fixture();

    container.image.registry.url =
      "https://other.example/v2";

    expect(resolvedVersion(container, "installed"))
      .toBeUndefined();
  });

  it("rejects malformed release versions", () => {
    const container = fixture();

    container.versionEvidence.installed.version = "24.04";

    expect(resolvedVersion(container, "installed"))
      .toBeUndefined();
  });

  it("does not expose an available proof while snoozed", () => {
    const container = fixture();

    container.isSnoozed = true;

    expect(resolvedVersion(container, "available"))
      .toBeUndefined();

    expect(resolvedVersion(container, "installed"))
      .toBeDefined();
  });

  it("preserves ordinary metadata when evidence is absent", () => {
    const container = fixture();

    const original = { ...container, versionEvidence: undefined };

    expect(formatCurrentVersion(original).inlineLabel)
      .toBe("latest (24.04)");
  });

  it("provides verified release details", () => {
    expect(resolvedVersionDetails(fixture(), "installed"))
      .toMatchObject({
        title: "Verified release version",
        label: "4.1.12.1122",
        releaseTag: "v4.1.12.1122",
      });
  });
});

import { mount } from "@vue/test-utils";
import ContainerImage from "@/components/ContainerImage.vue";
import ContainerUpdate from "@/components/ContainerUpdate.vue";

describe("Rendered native version evidence", () => {
  it("renders installed release evidence alongside raw metadata", () => {
    const container = fixture();

    const wrapper = mount(ContainerImage, {
      props: {
        image: container.image,
        versionContainer: container,
      },
    });

    try {
      expect(wrapper.text()).toContain("Verified release version");
      expect(wrapper.text()).toContain("4.1.12.1122");
      expect(wrapper.text()).toContain("Version (publisher metadata)");
      expect(wrapper.text()).toContain("24.04");
    } finally {
      wrapper.unmount();
    }
  });

  it("renders available release evidence in update details", () => {
    const container = fixture();

    const wrapper = mount(ContainerUpdate, {
      props: {
        result: container.result,
        updateAvailable: true,
        updateKind: container.updateKind,
        versionContainer: container,
      },
    });

    try {
      expect(wrapper.text()).toContain("Verified release version");
      expect(wrapper.text()).toContain("4.1.13.1123");
      expect(wrapper.text()).toContain("24.04");
    } finally {
      wrapper.unmount();
    }
  });

  it("hides evidence when the candidate identity changes", async () => {
    const container = fixture();

    const wrapper = mount(ContainerUpdate, {
      props: {
        result: container.result,
        updateAvailable: true,
        updateKind: container.updateKind,
        versionContainer: container,
      },
    });

    try {
      expect(wrapper.text()).toContain("Verified release version");

      await wrapper.setProps({
        versionContainer: {
          ...container,
          result: {
            ...container.result,
            digest: sha("f"),
          },
        },
      });

      expect(wrapper.text()).not.toContain("Verified release version");
    } finally {
      wrapper.unmount();
    }
  });

  it("renders ordinary image details without any evidence", () => {
    const wrapper = mount(ContainerImage, {
      props: {
        image: fixture().image,
      },
    });

    try {
      expect(wrapper.text()).toContain("24.04");
      expect(wrapper.text()).not.toContain("Verified release version");
    } finally {
      wrapper.unmount();
    }
  });
});

describe("Native build evidence", () => {
  function buildFixture() {
    const container = fixture();
    const installed = container.versionEvidence.installed;

    const metadata = {
      provider: "immutable_image_config",
      source: "https://github.com/passteque/gluetun",
      revision: "a".repeat(40),
      created: "2026-01-01T00:00:00Z",
      manifest: installed.identity.manifest,
      config: installed.identity.config,
    };

    const development = {
      version: "3.42.0-dev",
      releaseTag: "v3.41.4-rc2",
      branch: "master",
      source:
        "https://github.com/passteque/gluetun/releases/tag/v3.41.4-rc2",
      revision: metadata.revision,
      verifiedAt: Date.now(),
    };

    return {
      ...container,
      versionEvidence: {
      channel: "latest",
        installed: {
          ...installed,
          kind: "build",
          metadata,
          development,
        },
      },
    };
  }

  it("displays verified development builds and source details", () => {
    const container = buildFixture();

    expect(resolvedVersion(container, "installed"))
      .toBe("3.42.0-dev · aaaaaaa");

    expect(resolvedVersionDetails(container, "installed"))
      .toMatchObject({
        title: "Verified development build",
        revision: "a".repeat(40),
      });
  });

  it("falls back to commit when development lineage expires", () => {
    const container = buildFixture();

    container.versionEvidence.installed.development.verifiedAt -=
      6 * 3600000 + 1;

    expect(resolvedVersion(container, "installed"))
      .toBe("build aaaaaaa");
  });

  it("rejects invalid build configuration evidence", () => {
    const container = buildFixture();

    container.versionEvidence.installed.metadata.config = sha("f");

    expect(resolvedVersion(container, "installed"))
      .toBeUndefined();
  });

  it("rejects malformed source revisions", () => {
    const container = buildFixture();

    container.versionEvidence.installed.metadata.revision =
      "invalid";

    expect(resolvedVersion(container, "installed"))
      .toBeUndefined();
  });

  it("rejects unrelated development revisions", () => {
    const container = buildFixture();

    container.versionEvidence.installed.development.revision =
      "f".repeat(40);

    expect(resolvedVersion(container, "installed"))
      .toBe("build aaaaaaa");
  });

  it("displays component versions separately from application releases", () => {
    const container = buildFixture();

    const component = {
      ...container,
      versionEvidence: {
      channel: "latest",
        installed: {
          ...container.versionEvidence.installed,
          metadata: {
            ...container.versionEvidence.installed.metadata,
            component: "HAProxy",
            componentVersion: "3.4.9",
          },
        },
      },
    };

    expect(resolvedVersion(component, "installed"))
      .toBe("HAProxy 3.4.9");

    expect(resolvedVersionDetails(component, "installed")?.title)
      .toBe("Verified component version");
  });
});

describe("Installed parent image index evidence", () => {
  function indexedFixture() {
    const container = fixture();

    container.image.id = sha("e");
    container.versionEvidence.installed.installedImageId =
      container.image.id;

    return container;
  }

  it("accepts a backend-verified parent index identity", () => {
    const container = indexedFixture();

    expect(resolvedVersion(container, "installed"))
      .toBe("4.1.12.1122");

    expect(formatCurrentVersion(container).inlineLabel)
      .toBe("latest (4.1.12.1122)");
  });

  it("rejects a different current image ID", () => {
    const container = indexedFixture();

    container.image.id = sha("f");

    expect(resolvedVersion(container, "installed"))
      .toBeUndefined();
  });

  it("rejects missing installed identity binding", () => {
    const container = indexedFixture();

    expect(resolvedVersion({
      ...container,
      versionEvidence: {
      channel: "latest",
        ...container.versionEvidence,
        installed: {
          ...container.versionEvidence.installed,
          installedImageId: undefined,
        },
      },
    }, "installed")).toBeUndefined();
  });

  it("still rejects a changed platform digest", () => {
    const container = indexedFixture();

    container.image.digest.value = sha("f");

    expect(resolvedVersion(container, "installed"))
      .toBeUndefined();
  });

  it("renders verified parent index evidence in image details", () => {
    const container = indexedFixture();

    const wrapper = mount(ContainerImage, {
      props: {
        image: container.image,
        versionContainer: container,
      },
    });

    try {
      expect(wrapper.text()).toContain("Verified release version");
      expect(wrapper.text()).toContain("4.1.12.1122");
    } finally {
      wrapper.unmount();
    }
  });
});


describe("Configured channel evidence binding", () => {
  it("rejects both proofs after a configured tag changes", () => {
    const container = fixture();

    expect(resolvedVersion(container, "installed")).toBeDefined();
    expect(resolvedVersion(container, "available")).toBeDefined();

    container.image.tag.value = "nightly";
    container.result.tag = "nightly";

    expect(resolvedVersion(container, "installed")).toBeUndefined();
    expect(resolvedVersion(container, "available")).toBeUndefined();
  });

  it("rejects evidence without a configured channel binding", () => {
    const container = fixture();

    expect(resolvedVersion({
      ...container,
      versionEvidence: {
        ...container.versionEvidence,
        channel: undefined,
      },
    }, "installed")).toBeUndefined();
  });
});


describe("Verified candidate display semantics", () => {
  it("does not label a verified candidate as a rebuild based on legacy classification", () => {
    const original = fixture();

    const container = {
      ...original,
      updateKind: {
        ...original.updateKind,
        semverDiff: "rebuild",
      },
    };

    const expected = resolvedVersion(container, "available");

    expect(expected).toBeDefined();

    const formatted = formatVerifiedCandidate(container);

    expect(formatted.primary).toBe(expected);
    expect(formatted.isRebuild).toBe(false);
    expect(formatted.isDigest).toBe(true);
    expect(formatted.inlineLabel).not.toContain("rebuild");
    expect(formatted.copyValue).toBe(container.result.digest);
    expect(container.updateKind.semverDiff).toBe("rebuild");
  });

  it("retains legacy rebuild display when verified candidate evidence is absent", () => {
    const original = fixture();

    const container = {
      ...original,
      image: {
        ...original.image,
        version: "1.2.3",
      },
      result: {
        ...original.result,
        version: "1.2.3",
      },
      updateKind: {
        ...original.updateKind,
        semverDiff: "rebuild",
      },
      versionEvidence: {
        ...original.versionEvidence,
        available: undefined,
      },
    };

    expect(resolvedVersion(container, "available")).toBeUndefined();

    const formatted = formatVerifiedCandidate(container);

    expect(formatted.primary).toBe("1.2.3");
    expect(formatted.isRebuild).toBe(true);
    expect(formatted.inlineLabel).toBe("1.2.3 (rebuild)");
  });

  it("does not use a verified installed version as unverified candidate metadata", () => {
    const original = fixture();

    const container = {
      ...original,
      image: {
        ...original.image,
        version: "1.2.3",
      },
      result: {
        ...original.result,
        version: "1.2.3",
      },
      updateKind: {
        ...original.updateKind,
        semverDiff: undefined,
      },
      versionEvidence: {
        ...original.versionEvidence,
        available: undefined,
      },
    };

    expect(resolvedVersion(container, "installed")).toBeDefined();
    expect(resolvedVersion(container, "available")).toBeUndefined();

    expect(formatVerifiedCandidate(container).isRebuild).toBe(true);
  });
});
