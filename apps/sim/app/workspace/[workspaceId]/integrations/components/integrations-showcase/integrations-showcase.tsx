import { BrandIcon } from '@/blocks/brand-icon'
import { getBlockDisplay } from '@/blocks/display'

/**
 * Fixed grid coordinates for the brand tiles displayed inside the showcase.
 * Coordinates are 1-based and match the 48px CSS grid.
 */
const SHOWCASE_TILES = [
  { id: 'slack', col: 2, row: 1 },
  { id: 'outlook', col: 5, row: 1 },
  { id: 'notion', col: 8, row: 1 },
  { id: 'linear', col: 10, row: 1 },
  { id: 'jira', col: 13, row: 1 },
  { id: 'google_calendar', col: 15, row: 1 },
  { id: 'airtable', col: 3, row: 2 },
  { id: 'hubspot', col: 7, row: 2 },
  { id: 'salesforce', col: 11, row: 2 },
  { id: 'microsoft_teams', col: 14, row: 2 },
  { id: 'google_sheets', col: 4, row: 3 },
  { id: 'asana', col: 6, row: 3 },
  { id: 'confluence', col: 8, row: 3 },
  { id: 'dropbox', col: 12, row: 3 },
] as const

interface IntegrationsShowcaseProps {
  /** Tiles whose block type fails this check are left out of the grid. */
  isTileVisible: (blockType: string) => boolean
}

/** The showcase's 48px grid, drawn in the divider ink on the frame's fill. */
const SHOWCASE_GRID_STYLE = {
  backgroundImage:
    'linear-gradient(to right, var(--border) 1px, transparent 1px), linear-gradient(to bottom, var(--border) 1px, transparent 1px)',
  backgroundSize: '48px 48px',
} as const

/**
 * Decorative integrations grid: a 144px framed grid with a curated set of
 * brand glyphs, each on a 36px canvas tile. `ShowcaseWithExplore` sets its CTA inside the
 * frame's bottom-right corner.
 */
export function IntegrationsShowcase({ isTileVisible }: IntegrationsShowcaseProps) {
  return (
    <div
      aria-hidden
      className='relative grid h-36 w-full grid-cols-[repeat(auto-fill,48px)] grid-rows-[repeat(3,48px)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-2)]'
      style={SHOWCASE_GRID_STYLE}
    >
      {SHOWCASE_TILES.map((tile) => {
        const block = getBlockDisplay(tile.id)
        if (!block || !isTileVisible(tile.id)) return null
        return (
          <div
            key={tile.id}
            style={{ gridColumnStart: tile.col, gridRowStart: tile.row }}
            className='m-1.5 flex size-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--bg)] shadow-subtle'
          >
            <BrandIcon icon={block.icon} className='size-5.5' />
          </div>
        )
      })}
    </div>
  )
}
