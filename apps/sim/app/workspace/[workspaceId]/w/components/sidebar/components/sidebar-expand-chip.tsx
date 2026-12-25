import { Chip } from '@sim/emcn'
import { PanelLeft } from '@sim/emcn/icons'
import { IdentityTile } from '@/components/identity-tile/identity-tile'
import { formatShortcut } from '@/lib/core/utils/platform'
import { SidebarTooltip } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-tooltip'
import { SIDEBAR_RAIL_CHIP_CLASS } from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'

interface SidebarExpandChipProps {
  /** The workspace's or organization's tile; null while it has not loaded. */
  identity: { initial: string; logoUrl?: string | null; alt?: string } | null
  onExpand?: () => void
}

/** The collapsed rail's top chip: the identity tile, which turns into Expand sidebar on hover. */
export function SidebarExpandChip({ identity, onExpand }: SidebarExpandChipProps) {
  return (
    <SidebarTooltip label='Expand sidebar' enabled shortcut={formatShortcut('B')}>
      <Chip
        aria-label='Expand sidebar'
        onClick={onExpand}
        fullWidth
        className={SIDEBAR_RAIL_CHIP_CLASS}
        leftAdornment={
          <div className='relative flex size-4 shrink-0 items-center justify-center'>
            {identity && (
              <>
                <IdentityTile {...identity} className='group-hover:invisible' />
                <PanelLeft
                  aria-hidden
                  className='pointer-events-none invisible absolute inset-0 m-auto size-4 rotate-180 text-[var(--text-icon)] group-hover:visible'
                />
              </>
            )}
          </div>
        }
      />
    </SidebarTooltip>
  )
}
