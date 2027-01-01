'use client'

import { useState } from 'react'
import {
  ActivityRow,
  avatarInitial,
  Chip,
  chipVariants,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@sim/emcn'
import { Settings, UserPlus } from '@sim/emcn/icons'
import { useQueryClient } from '@tanstack/react-query'
import { IdentityTile } from '@/components/identity-tile/identity-tile'
import { getOrganizationSettingsHref } from '@/components/settings/navigation'
import { SettingsGuardedLink } from '@/components/settings/settings-guarded-link'
import { countLabel } from '@/lib/core/utils/count-label'
import type { OrganizationSurfaceContext } from '@/lib/organizations/surface'
import { warmOrganizationSettingsSectionQuery } from '@/app/o/[organizationId]/settings/settings-query-warmers'
import { InviteModal } from '@/app/workspace/[workspaceId]/components/invite-modal'
import { SidebarExpandChip } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-expand-chip'

interface OrganizationHeaderProps {
  organization: OrganizationSurfaceContext['organization']
  isOrganizationAdmin: boolean
  canInviteMembers: boolean
  isCollapsed: boolean
  /** Expands the rail; the collapsed header is itself the expand control. */
  onExpandSidebar: () => void
}

/**
 * The top-left organization chip. Expanded, it names the organization and opens
 * its card: the organization as a read-only row (mark, name, how many people
 * belong) with an outlined Invite, then Settings, which opens on its members.
 * Collapsed, it becomes the rail's expand control, swapping the mark for a panel
 * glyph on hover exactly as the workspace header does. The mark is the
 * organization's uploaded logo or its initial on the neutral tile.
 */
export function OrganizationHeader({
  organization,
  isOrganizationAdmin,
  canInviteMembers,
  isCollapsed,
  onExpandSidebar,
}: OrganizationHeaderProps) {
  const queryClient = useQueryClient()
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false)
  const initial = avatarInitial(organization.name)
  const mark = <IdentityTile initial={initial} logoUrl={organization.logo} />

  const warmMembers = () =>
    warmOrganizationSettingsSectionQuery(
      queryClient,
      { organizationId: organization.id, isAdmin: isOrganizationAdmin },
      'members'
    )

  if (isCollapsed) {
    return (
      <div className='min-w-0 flex-1'>
        <SidebarExpandChip
          identity={{ initial, logoUrl: organization.logo }}
          onExpand={onExpandSidebar}
        />
      </div>
    )
  }

  return (
    <div className='min-w-0 flex-1'>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Chip aria-label='Organization menu' className='max-w-full min-w-0' leftAdornment={mark}>
            {organization.name}
          </Chip>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align='start'
          side='bottom'
          sideOffset={8}
          width='menu'
          className='max-w-[calc(100vw-24px)]'
        >
          <ul className='m-0 list-none p-0'>
            <ActivityRow
              readOnly
              keepActionsInline
              leading={mark}
              title={organization.name}
              detail={countLabel(organization.memberCount, 'person', 'people')}
              actions={
                canInviteMembers && (
                  <DropdownMenuItem
                    className={chipVariants({
                      variant: 'border-shadow',
                      size: 'sm',
                      leading: true,
                    })}
                    onSelect={() => setIsInviteModalOpen(true)}
                  >
                    <UserPlus />
                    Invite
                  </DropdownMenuItem>
                )
              }
            />
          </ul>
          <DropdownMenuItem asChild>
            <SettingsGuardedLink
              href={getOrganizationSettingsHref(organization.id, 'members')}
              onPointerEnter={warmMembers}
              onFocus={warmMembers}
            >
              <Settings />
              Settings
            </SettingsGuardedLink>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {isInviteModalOpen && (
        <InviteModal
          open={isInviteModalOpen}
          onOpenChange={setIsInviteModalOpen}
          organizationId={organization.id}
          isOrganizationAdmin={isOrganizationAdmin}
          canInvite={canInviteMembers}
        />
      )}
    </div>
  )
}
