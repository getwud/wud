import DockerRegistryV2 from '../../DockerRegistryV2';

/**
 * Scaleway Container Registry integration.
 */
class Scaleway extends DockerRegistryV2 {
    protected registryPattern = /^(?:.+\.)?scw\.cloud$/;

    getConfigurationSchema() {
        return this.buildUrlAuthConfigurationSchema({
            includeUrl: false,
            includeLogin: false,
            extraKeys: {
                secretkey: this.joi.string(),
            },
        });
    }
}

export default Scaleway;
