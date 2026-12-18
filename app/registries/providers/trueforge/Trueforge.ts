import Ghcr from '../ghcr/Ghcr';

/**
 * Trueforge Container Registry integration.
 */
class Trueforge extends Ghcr {
    protected registryPattern = /^(?:.+\.)?oci\.trueforge\.org$/;
}

export default Trueforge;
