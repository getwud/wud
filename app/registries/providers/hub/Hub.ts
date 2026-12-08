import axios, { AxiosRequestConfig } from 'axios';
import Custom from '../custom/Custom';
import { getUserAgent } from '../../Registry';
import { ContainerImage } from '../../../model/container';
import { applyProxyConfig } from '../../../http/proxy';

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
        return !imageUrl || /^.*\.?docker.io$/.test(imageUrl);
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
        requestOptions: AxiosRequestConfig,
    ) {
        const axiosConfig: AxiosRequestConfig = {
            method: 'GET',
            url: `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${image.name}:pull&grant_type=password`,
            headers: {
                Accept: 'application/json',
                'User-Agent': getUserAgent(),
            },
        };

        if (requestOptions.responseType === 'arraybuffer') {
            axiosConfig.signal = requestOptions.signal;
            axiosConfig.timeout = 12000;
            axiosConfig.maxContentLength = 65536;
            axiosConfig.maxRedirects = 0;
        }

        // Add Authorization if any
        const credentials = this.getAuthCredentials();
        if (credentials) {
            axiosConfig.headers.Authorization = `Basic ${credentials}`;
        }

        if (this.configuration?.proxy) {
            applyProxyConfig(axiosConfig, this.configuration.proxy);
        }

        const response = await axios(axiosConfig);
        const requestOptionsWithAuth = requestOptions;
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
