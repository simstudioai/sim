import { AuditAction, AuditResourceType } from '@sim/audit'
import type { SimLinkFields } from '@/lib/sim-links/validation'

const VERBS = {
  [AuditAction.SIM_LINK_CREATED]: 'Created',
  [AuditAction.SIM_LINK_UPDATED]: 'Updated',
  [AuditAction.SIM_LINK_DELETED]: 'Deleted',
} as const

/** The audit entry for what was done to a link, named as members type it. */
export function simLinkAudit(
  action: keyof typeof VERBS,
  link: { id: string; name: string },
  metadata?: Record<string, unknown>
) {
  return {
    action,
    resourceType: AuditResourceType.SIM_LINK,
    resourceId: link.id,
    resourceName: `sim/${link.name}`,
    description: `${VERBS[action]} sim/${link.name}`,
    metadata,
  }
}

/** What a saved link now does, for its audit entry. */
export function savedSimLinkMetadata(
  link: Pick<SimLinkFields, 'url' | 'defaultUrl' | 'unlisted' | 'restrictEdit'>
): Record<string, unknown> {
  return {
    url: link.url,
    defaultUrl: link.defaultUrl,
    unlisted: link.unlisted,
    restrictEdit: link.restrictEdit,
  }
}
