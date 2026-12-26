import {
    HttpRequestOptions,
    httpRequest,
    isHttpError,
} from '../../../http/client';
import DockerRegistryV2 from '../../DockerRegistryV2';
import { ContainerImage } from '../../../model/container';

/**
 * Quay.io Registry integration.
 */
class Quay extends DockerRegistryV2 {
    protected registryPattern = /^(?:.+\.)?quay\.io$/;

    getConfigurationSchema() {
        return this.joi.alternatives([
            // Anonymous configuration
            this.joi.string().allow(''),

            // Auth configuration
            this.joi.object().keys({
                namespace: this.joi.string().required(),
                account: this.joi.string().required(),
                token: this.joi.string().required(),
            }),
        ]);
    }

    async authenticate(
        image: ContainerImage,
        requestOptions: HttpRequestOptions,
    ): Promise<HttpRequestOptions> {
        const requestOptionsWithAuth = requestOptions;
        let token: string | undefined;

        // Add Authorization if any
        const credentials = this.getAuthCredentials();
        if (credentials) {
            const request: HttpRequestOptions = {
                method: 'GET',
                url: `https://quay.io/v2/auth?service=quay.io&scope=repository:${image.name}:pull`,
                headers: {
                    Accept: 'application/json',
                    Authorization: `Basic ${credentials}`,
                },
                ...(this.configuration?.proxy
                    ? { proxy: this.configuration.proxy }
                    : {}),
            };
            try {
                const response = await httpRequest<{ token: string }>(request);
                token = response.data.token;
            } catch (e: any) {
                if (
                    (isHttpError(e) && e.status === 429) ||
                    e?.response?.status === 429
                ) {
                    throw e;
                }
                this.log.warn(
                    `Error when trying to get an access token (${e.message})`,
                );
            }
        }

        // Token? Put it in authorization header
        if (token) {
            requestOptionsWithAuth.headers =
                requestOptionsWithAuth.headers || {};
            requestOptionsWithAuth.headers.Authorization = `Bearer ${token}`;
        }
        return requestOptionsWithAuth;
    }

    getTagsPage(
        image: ContainerImage,
        _lastItem: string | undefined = undefined,
        link: string | undefined = undefined,
    ) {
        // Default items per page (not honoured by all registries)
        const itemsPerPage = 1000;
        let nextOrLast = '';
        if (link) {
            const nextPageRegex = link.match(/^.*next_page=(.*)$/);
            const lastRegex = link.match(/^.*last=(.*)>;.*$/);
            if (nextPageRegex) {
                nextOrLast = `&next_page=${nextPageRegex[1]}`;
            } else if (lastRegex) {
                nextOrLast = `&last=${lastRegex[1]}`;
            }
        }
        return this.callRegistry({
            image,
            url: `${image.registry.url}/${image.name}/tags/list?n=${itemsPerPage}${nextOrLast}`,
            resolveWithFullResponse: true,
        });
    }
}

export default Quay;
