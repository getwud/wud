import Custom from '../custom/Custom';
import { getUserAgent } from '../../Registry';
import { ContainerImage } from '../../../model/container';
import { HttpRequestOptions, httpRequest } from '../../../http/client';

/**
 * Docker Hub integration.
 */
class Hub extends Custom {
    async init() {
        this.configuration.url = 'https://registry-1.docker.io';
        if (this.configuration.token) {
            this.configuration.password = this.configuration.token;
        }
    }

    /**
     * Get the Hub configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.alternatives([
            this.joi.string().allow(''),
            this.joi.object().keys({
                login: this.joi.string(),
                password: this.joi.string(),
                token: this.joi.string(),
                auth: this.joi.string().base64(),
                watchdigest: this.joi.bool().optional(),
                suppressdigestwatchwarning: this.joi.bool().default(false),
            }),
        ]);
    }

    shouldWatchDigest(
        wudWatchDigestLabelValue: string,
        image: string,
        watchDigestDefault?: boolean,
    ) {
        let shouldWatch: boolean;
        if (wudWatchDigestLabelValue !== undefined) {
            shouldWatch = wudWatchDigestLabelValue.toLowerCase() === 'true';
        } else if (this.configuration.watchdigest !== undefined) {
            shouldWatch = this.configuration.watchdigest === true;
        } else {
            shouldWatch =
                watchDigestDefault !== undefined ? watchDigestDefault : false;
        }
        if (shouldWatch && !this.configuration.suppressdigestwatchwarning) {
            this.log.warn(
                `Watching digest for image ${image} may result in throttled requests`,
            );
        }

        return shouldWatch;
    }

    /**
     * Return true if image has no registry url.
     */
    match(imageUrl: string) {
        return !imageUrl || /^(?:.+\.)?docker\.io$/.test(imageUrl);
    }

    /**
     * Normalize images according to Hub characteristics.
     */
    normalizeImage(image: ContainerImage) {
        const imageNormalized = super.normalizeImage(image);
        if (imageNormalized.name) {
            imageNormalized.name = imageNormalized.name.includes('/')
                ? imageNormalized.name
                : `library/${imageNormalized.name}`;
        }
        return imageNormalized;
    }

    /**
     * Authenticate to Hub.
     */
    async authenticate(
        image: ContainerImage,
        requestOptions: HttpRequestOptions,
    ): Promise<HttpRequestOptions> {
        const tokenRequest: HttpRequestOptions = {
            method: 'GET',
            url: `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${image.name}:pull&grant_type=password`,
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

    getImageFullName(image: ContainerImage, tagOrDigest: string) {
        let fullName = super.getImageFullName(image, tagOrDigest);
        fullName = fullName.replace(/registry-1.docker.io\//, '');
        fullName = fullName.replace(/library\//, '');
        return fullName;
    }
}

export default Hub;
