import DockerRegistryV2 from '../../DockerRegistryV2';

/**
 * IBM Cloud Container Registry (ICR) integration.
 */
class Icr extends DockerRegistryV2 {
    protected registryPattern = /^(?:.+\.)?icr\.io$/;

    getConfigurationSchema() {
        return this.buildUrlAuthConfigurationSchema({
            includeUrl: false,
            includeLogin: false,
            extraKeys: {
                apikey: this.joi.string(),
            },
        });
    }
}

export default Icr;
