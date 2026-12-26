import { HttpRequestOptions, httpRequest } from '../../../http/client';
import DockerRegistryV2 from '../../DockerRegistryV2';
import { getUserAgent } from '../../Registry';
import { ContainerImage } from '../../../model/container';

/**
 * Google Container Registry integration.
 */
class Gcr extends DockerRegistryV2 {
    protected registryPattern = /^(?:.+\.)?gcr\.io$/;

    getConfigurationSchema() {
        return this.joi.alternatives([
            this.joi.string().allow(''),
            this.joi.object().keys({
                clientemail: this.joi.string().required(),
                privatekey: this.joi.string().required(),
            }),
        ]);
    }

    async authenticate(
        image: ContainerImage,
        requestOptions: HttpRequestOptions,
    ): Promise<HttpRequestOptions> {
        if (!this.configuration.clientemail) {
            return requestOptions;
        }
        const request: HttpRequestOptions = {
            method: 'GET',
            url: `https://gcr.io/v2/token?scope=repository:${image.name}:pull`,
            headers: {
                Accept: 'application/json',
                'User-Agent': getUserAgent(),
                Authorization: `Basic ${Gcr.base64Encode(
                    '_json_key',
                    JSON.stringify({
                        client_email: this.configuration.clientemail,
                        private_key: this.configuration.privatekey,
                    }),
                )}`,
            },
            ...(this.configuration?.proxy
                ? { proxy: this.configuration.proxy }
                : {}),
        };

        const response = await httpRequest<{ token: string }>(request);
        const requestOptionsWithAuth = requestOptions;
        requestOptionsWithAuth.headers = requestOptionsWithAuth.headers || {};
        requestOptionsWithAuth.headers.Authorization = `Bearer ${response.data.token}`;
        return requestOptionsWithAuth;
    }
}

export default Gcr;
