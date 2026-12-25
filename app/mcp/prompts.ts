import {
    JSON_RPC_INVALID_PARAMS,
    McpPromptDefinition,
    McpPromptResult,
    McpProtocolError,
} from './types';

const PROMPTS: McpPromptDefinition[] = [
    {
        name: 'triage_updates',
        description:
            'Triage all pending container updates, grouping them by risk level (patch, minor, major, digest) and highlighting release notes / compare links.',
        arguments: [
            {
                name: 'watcher',
                description: 'Optional watcher name to scope the triage.',
                required: false,
            },
        ],
    },
    {
        name: 'plan_stack_update',
        description:
            'Build an ordered, low-risk update plan for all containers in a specific Compose stack.',
        arguments: [
            {
                name: 'stack',
                description: 'Compose stack name to plan updates for.',
                required: true,
            },
        ],
    },
    {
        name: 'diagnose_errors',
        description:
            'Inspect containers currently reporting registry or watch errors and suggest concrete root causes and fixes.',
        arguments: [
            {
                name: 'watcher',
                description:
                    'Optional watcher name to scope the error diagnosis.',
                required: false,
            },
        ],
    },
];

export function listPrompts(): McpPromptDefinition[] {
    return PROMPTS;
}

function getOptionalStringArg(
    args: Record<string, unknown> | undefined,
    key: string,
): string | undefined {
    if (!args || args[key] === undefined) {
        return undefined;
    }
    const raw = args[key];
    if (typeof raw !== 'string') {
        throw new McpProtocolError(
            JSON_RPC_INVALID_PARAMS,
            `Prompt argument "${key}" must be a string`,
        );
    }
    const trimmed = raw.trim();
    return trimmed === '' ? undefined : trimmed;
}

export function getPrompt(
    name: string,
    args?: Record<string, unknown>,
): McpPromptResult {
    switch (name) {
        case 'triage_updates': {
            const watcher = getOptionalStringArg(args, 'watcher');
            const scopeClause = watcher
                ? ` for watcher "${watcher}"`
                : ' across all watchers';
            return {
                description: `Triage pending container updates${scopeClause}.`,
                messages: [
                    {
                        role: 'user',
                        content: {
                            type: 'text',
                            text: [
                                `Triage pending container updates${scopeClause} in WUD.`,
                                `1. Call get_update_summary${watcher ? ` with { "watcher": "${watcher}" }` : ''} to get the fleet overview.`,
                                `2. Call list_containers with { "updateAvailable": true${watcher ? `, "watcher": "${watcher}"` : ''} } to list pending updates.`,
                                '3. Group updates into: Safe patches, Minor feature updates, Breaking/Major updates, and Digest-only rebuilds.',
                                '4. For any major or high-impact update, call get_container to inspect changelogUrl, upstreamUrl, compareUrl, and associatedTriggers.',
                                '5. Present a concise prioritized action plan noting any snoozed or cooling-down containers.',
                            ].join('\n'),
                        },
                    },
                ],
            };
        }
        case 'plan_stack_update': {
            const stack = getOptionalStringArg(args, 'stack');
            if (!stack) {
                throw new McpProtocolError(
                    JSON_RPC_INVALID_PARAMS,
                    'Prompt "plan_stack_update" requires a non-empty "stack" argument',
                );
            }
            return {
                description: `Build an update plan for stack "${stack}".`,
                messages: [
                    {
                        role: 'user',
                        content: {
                            type: 'text',
                            text: [
                                `Create a safe, step-by-step update plan for the "${stack}" stack in WUD.`,
                                `1. Call list_containers with { "stack": "${stack}" } to inspect every service in the stack.`,
                                '2. For each container with an available update, call get_container to review its semverDiff, changelogUrl, compareUrl, recentHistory, and associatedTriggers.',
                                '3. Identify stateful dependencies (databases, caches, queues) vs stateless services and recommend update ordering.',
                                '4. Flag any major version jumps, breaking-change links to review before applying, and whether batch triggers (e.g. dockercompose) are associated.',
                            ].join('\n'),
                        },
                    },
                ],
            };
        }
        case 'diagnose_errors': {
            const watcher = getOptionalStringArg(args, 'watcher');
            const scopeClause = watcher
                ? ` for watcher "${watcher}"`
                : ' across all watchers';
            return {
                description: `Diagnose container watch/registry errors${scopeClause}.`,
                messages: [
                    {
                        role: 'user',
                        content: {
                            type: 'text',
                            text: [
                                `Diagnose container check errors${scopeClause} in WUD.`,
                                `1. Call list_containers with { "hasError": true${watcher ? `, "watcher": "${watcher}"` : ''} } to find failing containers.`,
                                '2. Call list_registries and list_watchers to inspect configured providers (credentials are masked).',
                                '3. For failing containers, call get_container and get_container_history to see whether errors are transient (e.g. rate limits / 429) or persistent (e.g. 401/403 auth, missing tag, invalid regex).',
                                '4. Summarize each root cause and provide concrete remediation steps.',
                            ].join('\n'),
                        },
                    },
                ],
            };
        }
        default:
            throw new McpProtocolError(
                JSON_RPC_INVALID_PARAMS,
                `Unknown prompt: ${name}`,
            );
    }
}
