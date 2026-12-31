import { HttpRequestOptions, httpRequest } from '../../../http/client';
import Custom from '../custom/Custom';
import { getUserAgent } from '../../Registry';
import { ContainerImage } from '../../../model/container';

/**
 * Gitea Container Registry integration.
 */
class Gitea extends Custom {
    protected defaultUrl = 'https://docker.gitea.com';

    getConfigurationSchema() {
        return this.joi.alternatives([
            this.joi.string().allow(''),
            this.joi.object().keys({
                url: this.joi
                    .string()
                    .uri()
                    .optional()
                    .default(this.defaultUrl),
                login: this.joi.alternatives().conditional('password', {
                    not: undefined,
                    then: this.joi.string().required(),
                    otherwise: this.joi.any().forbidden(),
                }),
                password: this.joi.alternatives().conditional('login', {
                    not: undefined,
                    then: this.joi.string().required(),
                    otherwise: this.joi.any().forbidden(),
                }),
                auth: this.joi.alternatives().conditional('login', {
                    not: undefined,
                    then: this.joi.any().forbidden(),
                    otherwise: this.joi
                        .alternatives()
                        .try(
                            this.joi.string().base64(),
                            this.joi.string().valid(''),
                        ),
                }),
            }),
        ]);
    }

    /**
     * Custom init behavior.
     */
    async init() {
        // Set default URL if not provided
        if (!this.configuration.url) {
            this.configuration.url = this.defaultUrl;
        }
        // Prepend the URL with https protocol if protocol is missing
        if (!this.configuration.url.toLowerCase().startsWith('http')) {
            this.configuration.url = `https://${this.configuration.url}`;
        }
    }

    /**
     * Return true if image registry match gitea fqdn.
     */
    match(imageUrl: string) {
        const fqdnConfigured = /(?:https?:\/\/)?(.*)/
            .exec(this.configuration.url)[1]
            .toLowerCase();
        const imageRegistryFqdn = /(?:https?:\/\/)?(.*)/
            .exec(imageUrl)[1]
            .toLowerCase();
        return fqdnConfigured === imageRegistryFqdn;
    }

    /**
     * Normalize image according to Gitea Container Registry characteristics.
     */
    normalizeImage(image: ContainerImage) {
        const imageNormalized = image;
        imageNormalized.registry.url = `${this.configuration.url}/v2`;
        return imageNormalized;
    }

    /**
     * Authenticate to Gitea/Forgejo Container Registry.
     */
    async authenticate(
        image: ContainerImage,
        requestOptions: HttpRequestOptions,
    ): Promise<HttpRequestOptions> {
        const tokenRequest: HttpRequestOptions = {
            method: 'GET',
            url: `${this.configuration.url}/v2/token?service=container_registry&scope=repository:${image.name}:pull`,
            headers: {
                Accept: 'application/json',
                'User-Agent': getUserAgent(),
            },
            ...(this.configuration?.proxy
                ? { proxy: this.configuration.proxy }
                : {}),
        };

        // Add Authorization if any
        const credentials = this.getAuthCredentials();
        if (credentials) {
            tokenRequest.headers!.Authorization = `Basic ${credentials}`;
        }

        const response = await httpRequest<{ token: string }>(tokenRequest);
        const requestOptionsWithAuth = requestOptions;
        requestOptionsWithAuth.headers = requestOptionsWithAuth.headers || {};
        requestOptionsWithAuth.headers.Authorization = `Bearer ${response.data.token}`;
        return requestOptionsWithAuth;
    }
}

export default Gitea;
