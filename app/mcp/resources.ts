import * as storeContainer from '../store/container';
import {
    buildUpdateSummary,
    formatCompactContainer,
    normalizeHistoryRows,
} from './formatters';
import {
    listFormattedRegistries,
    listFormattedTriggers,
    listFormattedWatchers,
} from './tools';
import {
    MCP_RESOURCE_NOT_FOUND,
    McpContext,
    McpProtocolError,
    McpResourceContent,
    McpResourceDefinition,
    McpResourceTemplateDefinition,
} from './types';

const STATIC_RESOURCES: McpResourceDefinition[] = [
    {
        uri: 'wud://summary',
        name: 'Fleet Update Summary',
        description:
            'Aggregated counts of monitored containers, pending updates by SemVer kind, errors, and watcher/stack breakdowns.',
        mimeType: 'application/json',
    },
    {
        uri: 'wud://containers',
        name: 'Monitored Containers',
        description:
            'Compact list of all monitored containers (raw labels omitted).',
        mimeType: 'application/json',
    },
    {
        uri: 'wud://watchers',
        name: 'Configured Watchers',
        description: 'All configured WUD watchers with secrets masked.',
        mimeType: 'application/json',
    },
    {
        uri: 'wud://triggers',
        name: 'Configured Triggers',
        description:
            'All configured WUD triggers with secrets masked and capability flags.',
        mimeType: 'application/json',
    },
    {
        uri: 'wud://registries',
        name: 'Configured Registries',
        description: 'All configured container registries with secrets masked.',
        mimeType: 'application/json',
    },
];

const RESOURCE_TEMPLATES: McpResourceTemplateDefinition[] = [
    {
        uriTemplate: 'wud://containers/{id}',
        name: 'Container Details',
        description:
            'Detailed container metadata (including labels, compareUrl, and recent history) by container ID.',
        mimeType: 'application/json',
    },
];

const CONTAINER_URI_PREFIX = 'wud://containers/';

export function listResources(): McpResourceDefinition[] {
    return STATIC_RESOURCES;
}

export function listResourceTemplates(): McpResourceTemplateDefinition[] {
    return RESOURCE_TEMPLATES;
}

function jsonResource(uri: string, data: unknown): McpResourceContent[] {
    return [
        {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(data, null, 2),
        },
    ];
}

export function readResource(
    uri: string,
    context?: McpContext,
): McpResourceContent[] {
    const includeConfiguration = context?.user?.role === 'admin';
    switch (uri) {
        case 'wud://summary':
            return jsonResource(
                uri,
                buildUpdateSummary(storeContainer.getContainers()),
            );
        case 'wud://containers':
            return jsonResource(
                uri,
                storeContainer
                    .getContainers()
                    .map((c) => formatCompactContainer(c)),
            );
        case 'wud://watchers':
            return jsonResource(
                uri,
                listFormattedWatchers(includeConfiguration),
            );
        case 'wud://triggers':
            return jsonResource(
                uri,
                listFormattedTriggers(includeConfiguration),
            );
        case 'wud://registries':
            return jsonResource(
                uri,
                listFormattedRegistries(includeConfiguration),
            );
        default:
            break;
    }

    if (uri.startsWith(CONTAINER_URI_PREFIX)) {
        const rawId = uri.slice(CONTAINER_URI_PREFIX.length);
        let containerId: string;
        try {
            containerId = decodeURIComponent(rawId);
        } catch {
            throw new McpProtocolError(
                MCP_RESOURCE_NOT_FOUND,
                `Resource not found: ${uri}`,
            );
        }
        if (!containerId) {
            throw new McpProtocolError(
                MCP_RESOURCE_NOT_FOUND,
                `Resource not found: ${uri}`,
            );
        }
        const container = storeContainer.getContainer(containerId);
        if (!container) {
            throw new McpProtocolError(
                MCP_RESOURCE_NOT_FOUND,
                `Container not found: ${containerId}`,
            );
        }
        const recentHistory = normalizeHistoryRows(
            storeContainer.getContainerHistory(container.id, 10),
        );
        return jsonResource(uri, {
            ...formatCompactContainer(container, { includeLabels: true }),
            recentHistory,
        });
    }

    throw new McpProtocolError(
        MCP_RESOURCE_NOT_FOUND,
        `Resource not found: ${uri}`,
    );
}
