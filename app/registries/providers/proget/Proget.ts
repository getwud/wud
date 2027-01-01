import DockerRegistryV2 from '../../DockerRegistryV2';

/**
 * Inedo ProGet integration.
 */
class Proget extends DockerRegistryV2 {
    protected useConfiguredUrlForNormalize = true;

    getConfigurationSchema() {
        return this.buildUrlAuthConfigurationSchema();
    }
}

export default Proget;
