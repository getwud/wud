import Gitea from '../gitea/Gitea';

/**
 * Forgejo Container Registry integration.
 */
class Forgejo extends Gitea {
    protected defaultUrl = 'https://code.forgejo.org';
}

export default Forgejo;
