import express, { Request, Response, Router } from 'express';
import nocache from './nocache';
import { isAdminRequest, requireRole } from './rbac';
import * as registry from '../registry';
import Component, { ComponentConfiguration } from '../registry/Component';
import { Container } from '../model/container';
import { UserRole } from '../store/user';
import { getAssociatedTriggerIds } from '../triggers/associatedTriggers';

export type ComponentKind = keyof registry.RegistryState;

export interface ComponentItemOptions {
    omitConfigurationWhenExcluded?: boolean;
    includeMutating?: boolean;
    kind?: ComponentKind;
}

export interface ComponentInitOptions {
    adminOnlyList?: boolean;
}

export interface ComponentItem {
    id: string;
    type: string;
    name: string;
    configuration?: ComponentConfiguration;
    supportsSimulation?: boolean;
    supportsBatch?: boolean;
    isMutating?: boolean;
}

export type ComponentLike = Pick<
    Component,
    'type' | 'name' | 'configuration' | 'maskConfiguration'
> & {
    supportsSimulation?: () => boolean;
    supportsBatch?: () => boolean;
    isMutating?: () => boolean;
};

/**
 * Extract only safe non-secret display fields from a component configuration
 * for non-admin callers.
 */
function getSanitizedConfiguration(
    component: ComponentLike,
): ComponentConfiguration {
    const rawConfig = component.configuration;
    if (rawConfig && typeof rawConfig.icon === 'string' && rawConfig.icon) {
        return { icon: rawConfig.icon };
    }
    return {};
}

/**
 * Map a Component to a displayable (api/ui) item.
 */
function mapComponentToItem(
    key: string,
    component: ComponentLike,
    includeConfiguration = true,
    kind?: ComponentKind,
    options: ComponentItemOptions = {},
): ComponentItem {
    const isTrigger = kind === 'trigger';
    const configurationEntry = includeConfiguration
        ? { configuration: component.maskConfiguration() }
        : options.omitConfigurationWhenExcluded
          ? {}
          : { configuration: getSanitizedConfiguration(component) };
    return {
        id: key,
        type: component.type,
        name: component.name,
        ...configurationEntry,
        // Triggers expose whether they support simulation and batch execution
        ...(typeof component.supportsSimulation === 'function'
            ? { supportsSimulation: component.supportsSimulation() }
            : isTrigger
              ? { supportsSimulation: false }
              : {}),
        ...(typeof component.supportsBatch === 'function'
            ? { supportsBatch: component.supportsBatch() }
            : isTrigger
              ? { supportsBatch: false }
              : {}),
        ...(options.includeMutating
            ? {
                  isMutating:
                      typeof component.isMutating === 'function'
                          ? component.isMutating()
                          : false,
              }
            : {}),
    };
}

/**
 * Return a list instead of a map.
 */
export function mapComponentsToList(
    components: Record<string, ComponentLike> | undefined,
    includeConfiguration = true,
    kind?: ComponentKind,
    options: ComponentItemOptions = {},
): ComponentItem[] {
    return Object.keys(components || {})
        .map((key) =>
            mapComponentToItem(
                key,
                (components || {})[key],
                includeConfiguration,
                kind,
                options,
            ),
        )
        .sort(
            (a, b) =>
                a.type.localeCompare(b.type) || a.name.localeCompare(b.name),
        );
}

/**
 * Return formatted triggers associated with a container, applying any
 * per-container threshold override from `wud.trigger.include`.
 */
export function getAssociatedTriggersForContainer(
    container: Container,
    includeConfiguration = true,
    options: ComponentItemOptions = {},
): ComponentItem[] {
    const associatedTriggerIds = getAssociatedTriggerIds(container);
    return mapComponentsToList(
        registry.getState().trigger || {},
        includeConfiguration,
        options.kind,
        options,
    )
        .filter((trigger) => associatedTriggerIds.has(trigger.id))
        .map((trigger) => {
            const threshold = associatedTriggerIds.get(trigger.id);
            if (threshold === undefined) {
                return trigger;
            }
            return {
                ...trigger,
                configuration: {
                    ...(trigger.configuration || {}),
                    threshold,
                },
            };
        });
}

/**
 * Get all components.
 */
export function getAll(req: Request, res: Response, kind: ComponentKind): void {
    const includeConfiguration = isAdminRequest(req);
    res.status(200).json(
        mapComponentsToList(
            registry.getState()[kind] || {},
            includeConfiguration,
            kind,
        ),
    );
}

/**
 * Get a component by id.
 */
export function getById(
    req: Request,
    res: Response,
    kind: ComponentKind,
): void {
    const { type, name } = req.params;
    const id = `${type}.${name}`;
    const components: Record<string, ComponentLike> =
        registry.getState()[kind] || {};
    const component = components[id];
    if (component) {
        res.status(200).json(mapComponentToItem(id, component, true, kind));
    } else {
        res.sendStatus(404);
    }
}

/**
 * Init the component router.
 */
export function init(
    kind: ComponentKind,
    options: ComponentInitOptions = {},
): Router {
    const router = express.Router();
    router.use(nocache());
    const listRoles: UserRole[] = options.adminOnlyList
        ? ['admin']
        : ['admin', 'rw', 'ro'];
    router.get(
        '/',
        requireRole(listRoles, 'read'),
        (req: Request, res: Response) => getAll(req, res, kind),
    );
    router.get(
        '/:type/:name',
        requireRole(['admin'], 'read'),
        (req: Request, res: Response) => getById(req, res, kind),
    );
    return router;
}
