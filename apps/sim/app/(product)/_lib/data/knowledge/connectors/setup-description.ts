import type { ConnectorAccessMode } from '@/lib/api/contracts/knowledge/connectors'
import type { ConnectorMeta } from '@/connectors/types'

/** Who finds what a new connector syncs, then what the source needs before it can. */
export function connectorSetupDescription(meta: ConnectorMeta, accessMode: ConnectorAccessMode) {
  const audience = {
    workspace: 'Everyone in this workspace can search what you sync',
    members: `Members connect their own accounts and find only what they can open in ${meta.name}`,
    admin: `People find only what they can already open in ${meta.name}`,
  }[accessMode]
  const needs = (accessMode === 'admin' && meta.adminSetupHint) || meta.setupNote
  return needs ? `${audience}. ${needs.replace(/\.$/, '')}` : audience
}
