import Forgejo from '../forgejo/Forgejo';

/**
 * Codeberg Container Registry integration.
 */
class Codeberg extends Forgejo {
    protected defaultUrl = 'https://codeberg.org';
}

export default Codeberg;
