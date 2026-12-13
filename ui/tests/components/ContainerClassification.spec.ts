import { mount } from "@vue/test-utils";
import ContainerClassification from "@/components/ContainerClassification.vue";
import ContainerUpdate from "@/components/ContainerUpdate.vue";

const sha = (value: string) => `sha256:${value.repeat(64)}`;

function fixture() {
  return {
    image: {
      id: sha("a"),
      tag: { value: "latest" },
      digest: { value: sha("1") },
    },
    updateAvailable: true,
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
      classification: "security_update",
      meaningful: true as boolean | null,
      reason: "Verified package changes",
      changes: [
        {
          package: "openssl",
          type: "apk",
          before: "3.5.9-r1",
          after: "3.5.10-r0",
        },
      ],
      securityEvidence: {
        status: "confirmed",
        count: 1,
        assessed: 1,
        incomplete: 0,
        fixes: [
          {
            cve: "CVE-2026-12345",
            advisory: "ALPINE-CVE-2026-12345",
            package: "openssl",
            before: "3.5.9-r1",
            after: "3.5.10-r0",
            fixed: "3.5.10-r0",
            url: "javascript:alert(1)",
          },
        ],
      },
      baseEvidence: {
        repository: "docker.io/example/base",
        changed: true,
        installedManifest: sha("3"),
        availableManifest: sha("4"),
        installedInheritedLayers: 2,
        availableInheritedLayers: 3,
      },
    },
  };
}

describe("ContainerClassification", () => {
  it("does not render without classification", () => {
    const wrapper = mount(ContainerClassification);

    expect(wrapper.find("section").exists()).toBe(false);

    wrapper.unmount();
  });

  it("renders security, package and base evidence", () => {
    const wrapper = mount(ContainerClassification, {
      props: { container: fixture() },
    });

    expect(wrapper.text()).toContain("Security update");
    expect(wrapper.text()).toContain("1 corroborated CVE fixes");
    expect(wrapper.text()).toContain("openssl");
    expect(wrapper.text()).toContain("3.5.9-r1");
    expect(wrapper.text()).toContain("3.5.10-r0");
    expect(wrapper.text()).toContain("Inherited base image: Changed");
    expect(wrapper.findAll("details")).toHaveLength(3);

    wrapper.unmount();
  });

  it("does not navigate to a supplied arbitrary advisory URL", () => {
    const wrapper = mount(ContainerClassification, {
      props: { container: fixture() },
    });

    const link = wrapper.get("a");

    expect(link.attributes("href")).toBe(
      "https://osv.dev/vulnerability/ALPINE-CVE-2026-12345",
    );

    expect(link.attributes("rel")).toBe("noopener noreferrer");

    wrapper.unmount();
  });

  it("removes stale evidence when the candidate changes", async () => {
    const wrapper = mount(ContainerClassification, {
      props: { container: fixture() },
    });

    const changed = fixture();
    changed.result.digest = sha("5");

    await wrapper.setProps({ container: changed });

    expect(wrapper.find("section").exists()).toBe(false);

    wrapper.unmount();
  });

  it("shows incomplete security assessment explicitly", () => {
    const container = fixture();
    container.updateClassification.securityEvidence.status = "incomplete";

    const wrapper = mount(ContainerClassification, {
      props: { container },
    });

    expect(wrapper.text()).toContain("Security assessment incomplete");

    wrapper.unmount();
  });

  it("renders inside the existing update panel", () => {
    const container = fixture();

    const wrapper = mount(ContainerUpdate, {
      props: {
        versionContainer: container,
        updateAvailable: true,
        result: container.result,
        updateKind: container.updateKind,
      },
    });

    expect(wrapper.findComponent(ContainerClassification).exists()).toBe(true);

    expect(wrapper.text()).toContain("Security update");
    expect(wrapper.text()).toContain("latest");

    wrapper.unmount();
  });
});
