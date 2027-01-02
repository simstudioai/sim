import type { MothershipResource } from '@/lib/mothership/resources/types'
import { isWorkspaceResourceType, type WorkspaceResourceLocation } from '@/lib/resources'

/**
 * Where a chat resource's own page is, or null when it has none the resource can address: search,
 * sources and the live desktop panels, a workflow folder, an integration (its page is addressed by
 * the catalog slug, not the block type the resource holds), and a log whose run is not known yet
 * (its page is addressed by run).
 */
export function chatResourceLocation(
  resource: Pick<MothershipResource, 'type' | 'id' | 'executionId'>,
  workspaceId: string
): WorkspaceResourceLocation | null {
  if (resource.type === 'log') {
    return resource.executionId ? { workspaceId, type: 'log', id: resource.executionId } : null
  }
  if (resource.type === 'integration' || !isWorkspaceResourceType(resource.type)) return null
  return { workspaceId, type: resource.type, id: resource.id }
}
