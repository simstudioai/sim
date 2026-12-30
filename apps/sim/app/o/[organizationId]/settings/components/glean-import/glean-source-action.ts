import type { MenuAction } from '@sim/emcn'
import type { GleanImportItem } from '@/lib/api/contracts/glean-import'
import { isSafeHttpUrl } from '@/lib/core/utils/urls'
import { openLinkAction } from '@/app/workspace/[workspaceId]/components/row-actions'

/** The way to an item's page in Glean. None where it has none, or is no longer there. */
export function gleanSourceAction(item: GleanImportItem): MenuAction | null {
  if (!item.sourceUrl || !isSafeHttpUrl(item.sourceUrl) || item.gone) return null
  return openLinkAction(item.sourceUrl, 'Open in Glean')
}
