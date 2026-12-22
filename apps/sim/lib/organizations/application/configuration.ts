import { AuditAction, auditChanges, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import {
  type DataRetentionSettings,
  organization,
  type SessionPolicySettings,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import type {
  OrganizationRetentionValues,
  UpdateOrganizationDataRetentionBody,
  UpdateOrganizationSessionPolicyBody,
} from '@/lib/api/contracts/organization'
import { eagerClampOrgSessions, invalidateSessionPolicyCache } from '@/lib/auth/session-policy'
import { CLEANUP_CONFIG } from '@/lib/billing/cleanup-dispatcher'
import {
  isOrganizationFeatureEntitled,
  isOrganizationOnEnterprisePlan,
} from '@/lib/billing/core/subscription'
import { isBillingEnabled, isSessionPoliciesEnabled } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { coercePiiLanguage } from '@/lib/guardrails/pii-entities'
import { DELETED_MEETING_RETENTION_HOURS } from '@/lib/meetings/constants'
import { isMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { defineOrganizationConfigurationUseCase } from '@/lib/organizations/application/authorized-configuration-use-case'
import { organizationConfigurationOperations } from '@/lib/organizations/application/configuration-operations'
import { saveDataRetention } from '@/lib/organizations/data-retention'

const logger = createLogger('OrganizationConfiguration')

interface OrganizationInput {
  organizationId: string
}

type SessionPolicyInput = OrganizationInput & { settings: UpdateOrganizationSessionPolicyBody }
type DataRetentionInput = OrganizationInput & { settings: UpdateOrganizationDataRetentionBody }

function requireOrganization<T>(row: T | undefined): T {
  if (!row) throw new OrchestrationError('not_found', 'Organization not found')
  return row
}

function configuredSessionPolicy(settings: SessionPolicySettings | null | undefined) {
  return {
    maxSessionHours: settings?.maxSessionHours ?? null,
    idleTimeoutHours: settings?.idleTimeoutHours ?? null,
  }
}

/** How long meetings are kept, with the default in place of a period never chosen. */
function meetingRetention(settings: DataRetentionSettings | null | undefined) {
  return {
    meetingTranscriptRetentionHours: settings?.meetingTranscriptRetentionHours ?? null,
    deletedMeetingRetentionHours:
      settings?.deletedMeetingRetentionHours === undefined
        ? DELETED_MEETING_RETENTION_HOURS
        : settings.deletedMeetingRetentionHours,
  }
}

function retentionDefaults(meetingsEnabled: boolean): OrganizationRetentionValues {
  return {
    logRetentionHours: CLEANUP_CONFIG['cleanup-logs'].defaults.enterprise,
    softDeleteRetentionHours: CLEANUP_CONFIG['cleanup-soft-deletes'].defaults.enterprise,
    taskCleanupHours: CLEANUP_CONFIG['cleanup-tasks'].defaults.enterprise,
    fileVersionRetentionHours: CLEANUP_CONFIG['cleanup-file-versions'].defaults.enterprise,
    unusedDocumentReviewHours: null,
    detachedConnectorDocumentRetentionHours: null,
    ...(meetingsEnabled ? meetingRetention(null) : {}),
    piiRedaction: null,
    retentionOverrides: null,
  }
}

function configuredRetention(
  settings: DataRetentionSettings | null | undefined,
  meetingsEnabled: boolean
): OrganizationRetentionValues {
  return {
    logRetentionHours: settings?.logRetentionHours ?? null,
    softDeleteRetentionHours: settings?.softDeleteRetentionHours ?? null,
    taskCleanupHours: settings?.taskCleanupHours ?? null,
    fileVersionRetentionHours: settings?.fileVersionRetentionHours ?? null,
    unusedDocumentReviewHours: settings?.unusedDocumentReviewHours ?? null,
    detachedConnectorDocumentRetentionHours:
      settings?.detachedConnectorDocumentRetentionHours ?? null,
    ...(meetingsEnabled ? meetingRetention(settings) : {}),
    piiRedaction: settings?.piiRedaction?.rules
      ? {
          rules: settings.piiRedaction.rules.map((rule) => ({
            ...rule,
            language: coercePiiLanguage(rule.language),
            stages: rule.stages
              ? {
                  input: {
                    ...rule.stages.input,
                    language: coercePiiLanguage(rule.stages.input?.language),
                  },
                  blockOutputs: {
                    ...rule.stages.blockOutputs,
                    language: coercePiiLanguage(rule.stages.blockOutputs?.language),
                  },
                  logs: {
                    ...rule.stages.logs,
                    language: coercePiiLanguage(rule.stages.logs?.language),
                  },
                }
              : undefined,
          })),
        }
      : null,
    retentionOverrides: settings?.retentionOverrides ?? null,
  }
}

export const getOrganizationSessionPolicy = defineOrganizationConfigurationUseCase({
  operation: organizationConfigurationOperations.readSessionPolicy,
  async execute({ input }: { input: OrganizationInput }) {
    const [row] = await db
      .select({ sessionPolicySettings: organization.sessionPolicySettings })
      .from(organization)
      .where(eq(organization.id, input.organizationId))
      .limit(1)
    const current = requireOrganization(row)
    return {
      isEnterprise: await isOrganizationFeatureEntitled(
        input.organizationId,
        isSessionPoliciesEnabled
      ),
      configured: configuredSessionPolicy(current.sessionPolicySettings),
    }
  },
})

export const updateOrganizationSessionPolicy = defineOrganizationConfigurationUseCase({
  operation: organizationConfigurationOperations.updateSessionPolicy,
  administratorError:
    'Forbidden - Only organization owners and admins can update the session policy',
  async execute({ input }: { input: SessionPolicyInput }) {
    if (!(await isOrganizationFeatureEntitled(input.organizationId, isSessionPoliciesEnabled))) {
      throw new OrchestrationError(
        'forbidden',
        isBillingEnabled
          ? 'Session policies are available on Enterprise plans only'
          : 'Session policies are disabled. Set ENTERPRISE_ENABLED or SESSION_POLICIES_ENABLED to enable them.'
      )
    }
    const settings = configuredSessionPolicy(input.settings)
    const current = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ name: organization.name, settings: organization.sessionPolicySettings })
        .from(organization)
        .where(eq(organization.id, input.organizationId))
        .for('no key update')
        .limit(1)
      const [result] = await tx
        .update(organization)
        .set({
          sessionPolicySettings: settings,
          updatedAt: new Date(),
        })
        .where(eq(organization.id, input.organizationId))
        .returning({ id: organization.id })
      requireOrganization(result)
      await eagerClampOrgSessions(input.organizationId, settings, tx)
      return requireOrganization(row)
    })
    invalidateSessionPolicyCache(input.organizationId)
    logger.info('Updated organization session policy', { organizationId: input.organizationId })
    return {
      data: { isEnterprise: true, configured: settings },
      organizationName: current.name,
      auditedChanges: auditChanges(configuredSessionPolicy(current.settings), settings),
    }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORGANIZATION_SESSION_POLICY_UPDATED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    resourceName: result.organizationName,
    description: 'Updated session policy',
    metadata: { changes: result.auditedChanges },
  }),
})

export const getOrganizationDataRetention = defineOrganizationConfigurationUseCase({
  operation: organizationConfigurationOperations.readDataRetention,
  async execute({ input }: { input: OrganizationInput }) {
    const [row] = await db
      .select({ settings: organization.dataRetentionSettings })
      .from(organization)
      .where(eq(organization.id, input.organizationId))
      .limit(1)
    const current = requireOrganization(row)
    const isEnterprise =
      !isBillingEnabled || (await isOrganizationOnEnterprisePlan(input.organizationId))
    const meetingsEnabled = await isMeetingsEnabled(input.organizationId)
    const configured = configuredRetention(current.settings, meetingsEnabled)
    const defaults = retentionDefaults(meetingsEnabled)
    /** How long meetings are kept is followed whatever the plan is now. */
    const effective = isEnterprise
      ? configured
      : { ...defaults, ...(meetingsEnabled ? meetingRetention(current.settings) : {}) }
    return { isEnterprise, defaults, configured, effective }
  },
})

export const updateOrganizationDataRetention = defineOrganizationConfigurationUseCase({
  operation: organizationConfigurationOperations.updateDataRetention,
  administratorError: 'Forbidden - Only organization owners and admins can update data retention',
  async execute({ input }: { input: DataRetentionInput }) {
    if (isBillingEnabled && !(await isOrganizationOnEnterprisePlan(input.organizationId))) {
      throw new OrchestrationError(
        'forbidden',
        'Data retention is available on Enterprise plans only'
      )
    }
    const meetingsEnabled = await isMeetingsEnabled(input.organizationId)
    const { organizationName, settings, auditedChanges } = await saveDataRetention(
      input.organizationId,
      input.settings,
      { meetingsEnabled }
    )
    const configured = configuredRetention(settings, meetingsEnabled)
    return {
      data: {
        isEnterprise: true,
        defaults: retentionDefaults(meetingsEnabled),
        configured,
        effective: configured,
      },
      organizationName,
      auditedChanges,
    }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORGANIZATION_UPDATED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    resourceName: result.organizationName,
    description: 'Updated data retention settings',
    metadata: { changes: result.auditedChanges },
  }),
})
