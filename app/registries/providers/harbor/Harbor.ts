import DockerRegistryV2 from '../../DockerRegistryV2';

/**
 * Harbor Container Registry integration.
 */
class Harbor extends DockerRegistryV2 {
    protected useConfiguredUrlForNormalize = true;

    getConfigurationSchema() {
        return this.buildUrlAuthConfigurationSchema();
    }
}

export default Harbor;
