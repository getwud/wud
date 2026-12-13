import type { Container } from '../model/container';
import {
    classificationEnabled,
    readUpdateClassification,
} from '../watchers/classificationRuntime';
import { classificationTarget } from '../watchers/updateClassification';
import { withVersionEvidence } from '../watchers/versionEvidence';

export interface PublicUpdateClassification {
    status: 'awaiting_evidence' | 'assessed';
    installedReference: string;
    availableReference: string;
    classification?:
        | 'identical_platform_image'
        | 'application_update'
        | 'dependency_update'
        | 'application_and_dependency_update'
        | 'security_update'
        | 'unverified';
    meaningful: boolean | null;
    reason?: string;
    applicationChanged?: boolean | null;
    primaryClassification?: string;
    primaryReason?: string;
    changes?: Array<{
        package: string;
        type: string;
        before: string | null;
        after: string | null;
    }>;
    baseEvidence?: {
        repository: string;
        installedManifest: string;
        availableManifest: string;
        installedInheritedLayers: number;
        availableInheritedLayers: number;
        changed: boolean;
    };
    securityEvidence?: {
        status: 'confirmed' | 'no_matches' | 'incomplete';
        count: number;
        assessed: number;
        incomplete: number;
        fixes: Array<{
            cve: string;
            package: string;
            binaryPackages: string[];
            ecosystem: string;
            before: string;
            after: string;
            fixed: string;
            advisory: string;
            url: string;
        }>;
    };
}

/**
 * Project cached evidence onto the authenticated container
 * response. Never initiate network requests from an API read.
 *
 * Internal registry identities, raw image configurations,
 * attestation documents and transport details are excluded.
 */
export function withUpdateClassification(container: Container): Container & {
    updateClassification?: PublicUpdateClassification;
} {
    if (!classificationEnabled()) {
        return container;
    }

    const target = classificationTarget(container);

    if (!target) return container;

    const evidence = readUpdateClassification(container);

    const identity = {
        installedReference: target.installedReference,
        availableReference: target.availableReference,
    };

    if (!evidence) {
        return {
            ...container,
            updateClassification: {
                ...identity,
                status: 'awaiting_evidence',
                meaningful: null,
            },
        };
    }

    const base = evidence.baseEvidence;
    const security = evidence.securityEvidence;

    const updateClassification: PublicUpdateClassification = {
        ...identity,
        status: 'assessed',
        classification: evidence.classification,
        meaningful: evidence.meaningful,
        reason: evidence.reason,
        applicationChanged: evidence.applicationChanged,
        primaryClassification: evidence.primaryClassification,
        primaryReason: evidence.primaryReason,
        changes: evidence.changes.map((change) => ({
            package: change.package,
            type: change.type,
            before: change.before ?? null,
            after: change.after ?? null,
        })),
        ...(base
            ? {
                  baseEvidence: {
                      repository: base.repository,
                      installedManifest: base.installedManifest,
                      availableManifest: base.availableManifest,
                      installedInheritedLayers: base.installedInheritedLayers,
                      availableInheritedLayers: base.availableInheritedLayers,
                      changed: base.changed,
                  },
              }
            : {}),
        ...(security
            ? {
                  securityEvidence: {
                      status: security.status,
                      count: security.count,
                      assessed: security.assessed,
                      incomplete: security.incomplete,
                      fixes: security.fixes.map((fix) => ({
                          cve: fix.cve,
                          package: fix.package,
                          binaryPackages: [...fix.binaryPackages],
                          ecosystem: fix.ecosystem,
                          before: fix.before,
                          after: fix.after,
                          fixed: fix.fixed,
                          advisory: fix.advisory,
                          url: fix.url,
                      })),
                  },
              }
            : {}),
    };

    return {
        ...container,
        updateClassification,
    };
}

export function withContainerEvidence(container: Container): ReturnType<
    typeof withVersionEvidence
> & {
    updateClassification?: PublicUpdateClassification;
} {
    const versioned = withVersionEvidence(container);
    const classified = withUpdateClassification(container);

    if (classified === container) return versioned;

    return {
        ...versioned,
        updateClassification: classified.updateClassification,
    };
}
