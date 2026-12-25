import type { MenuAction } from '@sim/emcn'
import { ArrowUpRight } from '@sim/emcn/icons'
import type { GleanImportItem } from '@/lib/api/contracts/glean-import'
import { isSafeHttpUrl } from '@/lib/core/utils/urls'

/** The way to an item's page in Glean. None where it has none, or is no longer there. */
export function gleanSourceAction(item: GleanImportItem): MenuAction | null {
  if (!item.sourceUrl || !isSafeHttpUrl(item.sourceUrl) || item.gone) return null
  return { label: 'Open in Glean', icon: ArrowUpRight, href: item.sourceUrl }
}
