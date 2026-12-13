import Ghcr from '../ghcr/Ghcr';

/**
 * Linux-Server Container Registry integration.
 */
class Lscr extends Ghcr {
    protected registryPattern = /^(?:.+\.)?lscr\.io$/;
}

export default Lscr;
