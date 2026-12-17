import { ChipLink } from '@sim/emcn'
import type { GleanImportItem } from '@/lib/api/contracts/glean-import'
import { isSafeHttpUrl } from '@/lib/core/utils/urls'

interface GleanSourceLinkProps {
  item: GleanImportItem
}

/** The way to an item's page in Glean. Nothing where it has none, or is no longer there. */
export function GleanSourceLink({ item }: GleanSourceLinkProps) {
  if (!item.sourceUrl || !isSafeHttpUrl(item.sourceUrl) || item.gone) return null
  return (
    <ChipLink
      href={item.sourceUrl}
      target='_blank'
      rel='noreferrer'
      aria-label={`Open in Glean: ${item.title || 'Untitled'}`}
    >
      Open in Glean
    </ChipLink>
  )
}
