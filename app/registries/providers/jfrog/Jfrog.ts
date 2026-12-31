import DockerRegistryV2 from '../../DockerRegistryV2';

/**
 * JFrog Container Registry (Artifactory) integration.
 */
class Jfrog extends DockerRegistryV2 {
    protected registryPattern = /^(?:.+\.)?jfrog\.io$/;

    protected useConfiguredUrlForNormalize = true;

    getConfigurationSchema() {
        return this.buildUrlAuthConfigurationSchema({ includeLogin: false });
    }
}

export default Jfrog;
