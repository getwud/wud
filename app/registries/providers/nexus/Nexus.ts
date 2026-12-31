import DockerRegistryV2 from '../../DockerRegistryV2';

/**
 * Sonatype Nexus Repository integration.
 */
class Nexus extends DockerRegistryV2 {
    protected useConfiguredUrlForNormalize = true;

    getConfigurationSchema() {
        return this.buildUrlAuthConfigurationSchema();
    }
}

export default Nexus;
