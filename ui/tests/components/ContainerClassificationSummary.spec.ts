import { mount } from "@vue/test-utils";
import ContainerClassificationSummary from "@/components/ContainerClassificationSummary.vue";

const digest = (part: string) => `sha256:${part.repeat(64)}`;

function fixture() {
  return {
    image: {
      id: digest("a"),
      tag: { value: "latest" },
      digest: { value: digest("1") },
    },
    result: {
      tag: "latest",
      digest: digest("2"),
    },
    updateAvailable: true,
    updateKind: {
      kind: "digest",
      remoteValue: digest("2"),
    },
    updateClassification: {
      status: "assessed",
      installedReference: digest("1"),
      availableReference: digest("2"),
      classification: "security_update",
      meaningful: true as boolean | null,
      reason: "Verified security and package changes",
      changes: [
        {
          package: "openssl",
          type: "apk",
          before: "1",
          after: "2",
        },
      ],
      securityEvidence: {
        status: "confirmed",
        count: 1,
        assessed: 1,
        incomplete: 0,
        fixes: [],
      },
      baseEvidence: {
        changed: true,
      },
    },
  };
}

describe("Container classification summary", () => {
  it("does not render when optional evidence is absent", () => {
    const wrapper = mount(ContainerClassificationSummary);

    expect(
      wrapper.find('[data-testid="update-classification-summary"]').exists(),
    ).toBe(false);

    wrapper.unmount();
  });

  it("shows concise security, package and base information", () => {
    const wrapper = mount(ContainerClassificationSummary, {
      props: { container: fixture() },
    });

    expect(wrapper.text()).toContain("Security update");
    expect(wrapper.text()).toContain("1 CVE fix");
    expect(wrapper.text()).toContain("1 package change");
    expect(wrapper.text()).toContain("Base changed");

    wrapper.unmount();
  });

  it("distinguishes an incomplete security assessment", () => {
    const container = fixture();

    container.updateClassification.securityEvidence.status = "incomplete";

    const wrapper = mount(ContainerClassificationSummary, {
      props: { container },
    });

    expect(wrapper.text()).toContain("Security assessment incomplete");

    wrapper.unmount();
  });

  it("removes stale classification when the candidate changes", async () => {
    const wrapper = mount(ContainerClassificationSummary, {
      props: { container: fixture() },
    });

    const changed = fixture();
    changed.result.digest = digest("3");

    await wrapper.setProps({ container: changed });

    expect(
      wrapper.find('[data-testid="update-classification-summary"]').exists(),
    ).toBe(false);

    wrapper.unmount();
  });

  it("renders the awaiting-evidence state", () => {
    const container = fixture();

    container.updateClassification.status = "awaiting_evidence";
    container.updateClassification.meaningful = null;

    const wrapper = mount(ContainerClassificationSummary, {
      props: { container },
    });

    expect(wrapper.text()).toContain("Awaiting evidence");
    expect(wrapper.text()).not.toContain("CVE fix");

    wrapper.unmount();
  });

  it("does not hide an update classified as identical", () => {
    const container = fixture();

    container.updateClassification.classification = "identical_platform_image";

    container.updateClassification.meaningful = false;
    container.updateClassification.changes = [];

    const wrapper = mount(ContainerClassificationSummary, {
      props: {
        container: {
          ...container,
          updateClassification: {
            ...container.updateClassification,
            baseEvidence: undefined,
            securityEvidence: undefined,
          },
        },
      },
    });

    expect(wrapper.text()).toContain("Identical platform image");

    expect(container.updateAvailable).toBe(true);

    wrapper.unmount();
  });
});
