// @ts-nocheck
import express from 'express';
import nocache from './nocache';
import { isAdminRequest, requireRole } from './rbac';
import * as registry from '../registry';
import { getAssociatedTriggerIds } from '../triggers/associatedTriggers';

/**
 * Extract only safe non-secret display fields from a component configuration
 * for non-admin callers.
 */
function getSanitizedConfiguration(component) {
    const rawConfig = component.configuration;
    if (rawConfig && typeof rawConfig.icon === 'string' && rawConfig.icon) {
        return { icon: rawConfig.icon };
    }
    return {};
}

/**
 * Map a Component to a displayable (api/ui) item.
 * @param key
 * @param component
 * @param includeConfiguration
 * @param kind
 * @param options
 * @returns {{id: *}}
 */
function mapComponentToItem(
    key,
    component,
    includeConfiguration = true,
    kind = undefined,
    options = {},
) {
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
 * @param components
 * @param includeConfiguration
 * @param kind
 * @param options
 * @returns {{id: string}[]}
 */
export function mapComponentsToList(
    components,
    includeConfiguration = true,
    kind = undefined,
    options = {},
) {
    return Object.keys(components || {})
        .map((key) =>
            mapComponentToItem(
                key,
                components[key],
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
 * @param container
 * @param includeConfiguration
 * @param options
 */
export function getAssociatedTriggersForContainer(
    container,
    includeConfiguration = true,
    options = {},
) {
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
 * @param req
 * @param res
 * @param kind
 */
export function getAll(req, res, kind) {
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
 * @param req
 * @param res
 * @param kind
 */
export function getById(req, res, kind) {
    const { type, name } = req.params;
    const id = `${type}.${name}`;
    const components = registry.getState()[kind] || {};
    const component = components[id];
    if (component) {
        res.status(200).json(mapComponentToItem(id, component, true, kind));
    } else {
        res.sendStatus(404);
    }
}

/**
 * Init the component router.
 * @param kind
 * @param options
 * @returns {*|Router}
 */
export function init(kind, options = {}) {
    const router = express.Router();
    router.use(nocache());
    const listRoles = options.adminOnlyList ? ['admin'] : ['admin', 'rw', 'ro'];
    router.get('/', requireRole(listRoles, 'read'), (req, res) =>
        getAll(req, res, kind),
    );
    router.get('/:type/:name', requireRole(['admin'], 'read'), (req, res) =>
        getById(req, res, kind),
    );
    return router;
}
