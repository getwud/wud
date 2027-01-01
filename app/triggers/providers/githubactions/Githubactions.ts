import { httpPost, type HttpResponse } from '../../../http/client';
import type { Container } from '../../../model/container';
import Trigger, { type TriggerConfiguration } from '../Trigger';

const DEFAULT_GITHUB_API = 'https://api.github.com';

export interface GithubactionsConfiguration extends TriggerConfiguration {
    owner?: string;
    repo?: string;
    token?: string;
    eventtype?: string;
    url?: string;
    disabletitle?: boolean;
}

export interface GithubactionsDispatchPayload {
    event_type: string;
    client_payload: Record<string, unknown>;
}

/**
 * GitHub Actions Trigger implementation (repository_dispatch)
 */
class Githubactions extends Trigger {
    public configuration: GithubactionsConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            owner: this.joi.string().trim().required(),
            repo: this.joi.string().trim().required(),
            token: this.joi.string().trim().required(),
            eventtype: this.joi.string().trim().default('wud-update'),
            url: this.joi
                .string()
                .uri({ scheme: ['http', 'https'] })
                .replace(/\/$/, '')
                .default(DEFAULT_GITHUB_API),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): GithubactionsConfiguration {
        return {
            ...this.configuration,
            url: Githubactions.maskUrl(this.configuration.url),
            token: Githubactions.mask(this.configuration.token),
        };
    }

    /**
     * Dispatch event to GitHub repository with container update details.
     */
    async trigger(container: Container): Promise<HttpResponse> {
        const payload: GithubactionsDispatchPayload = {
            event_type: this.configuration.eventtype!,
            client_payload: {
                title: this.configuration.disabletitle
                    ? ''
                    : this.renderSimpleTitle(container),
                message: this.renderSimpleBody(container),
                mode: 'simple',
                container: container.name,
                watcher: container.watcher,
                image: container.image?.name,
                localTag: container.updateKind?.localValue,
                remoteTag: container.updateKind?.remoteValue,
                link: container.result?.link,
                raw: container,
            },
        };
        return this.sendDispatch(payload);
    }

    /**
     * Dispatch batch event to GitHub repository with containers update details.
     */
    async triggerBatch(containers: Container[]): Promise<HttpResponse> {
        const payload: GithubactionsDispatchPayload = {
            event_type: this.configuration.eventtype!,
            client_payload: {
                title: this.configuration.disabletitle
                    ? ''
                    : this.renderBatchTitle(containers),
                message: this.renderBatchBody(containers),
                mode: 'batch',
                count: containers.length,
                containers: containers.map((c) => ({
                    container: c.name,
                    watcher: c.watcher,
                    image: c.image?.name,
                    localTag: c.updateKind?.localValue,
                    remoteTag: c.updateKind?.remoteValue,
                })),
            },
        };
        return this.sendDispatch(payload);
    }

    /**
     * Send dispatch request to GitHub Actions API.
     */
    async sendDispatch(
        payload: GithubactionsDispatchPayload,
    ): Promise<HttpResponse> {
        const endpoint = `${this.configuration.url}/repos/${encodeURIComponent(this.configuration.owner!)}/${encodeURIComponent(this.configuration.repo!)}/dispatches`;

        return httpPost(endpoint, payload, {
            headers: {
                Authorization: `Bearer ${this.configuration.token}`,
                Accept: 'application/vnd.github+json',
                'X-GitHub-Api-Version': '2022-11-28',
                'Content-Type': 'application/json',
            },
        });
    }
}

export default Githubactions;
