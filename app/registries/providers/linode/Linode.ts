import DockerRegistryV2 from '../../DockerRegistryV2';

/**
 * Linode / Akamai Container Registry integration.
 */
class Linode extends DockerRegistryV2 {
    protected registryPattern = /^(?:.+\.)?linode\.com$/;

    protected useConfiguredUrlForNormalize = true;

    getConfigurationSchema() {
        return this.buildUrlAuthConfigurationSchema();
    }
}

export default Linode;
