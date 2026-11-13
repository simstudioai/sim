'use client'

import { type RefObject, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { MenuItem } from '@sim/emcn/menu/action-menu'
import { AnchoredPopover } from '@sim/emcn/menu/anchored-popover'
import { Modal } from '@sim/emcn/modal'
import { RecipientField } from '@sim/emcn-platform/workspace-fields'
import dynamic from 'next/dynamic'
import styles from '@/app/(product)/_components/organization-menu/organization-menu.module.css'
import type { ShellData, ShellOrganizationActions } from '@/app/(product)/_lib/data/models/shell'
import { plural } from '@/app/(product)/_lib/shared/plural'

/** Lazy because its form reads real data, which a fixture session never loads. */
const InviteModal = dynamic(
  () =>
    import('@/app/(product)/_components/invite-modal/invite-modal').then(
      (module) => module.InviteModal
    ),
  { ssr: false }
)

interface OrganizationMenuProps {
  anchor: RefObject<HTMLElement | null>
  organization?: ShellData['organization']
  actions?: ShellOrganizationActions
  onSettings: () => void
  onOpen?: () => void
}

/**
 * The organization switcher at the top of the sidebar (docs/platform-brief.md L143–147): a button
 * with the organization's logo and name that opens a menu. The menu leads with the organization as
 * a read-only activity row (logo, name, member count) and an outline Invite button, then Settings,
 * `--gap-item` below. A product composition, not an EMCN component.
 */
export function OrganizationMenu({
  anchor,
  organization,
  actions,
  onSettings,
  onOpen,
}: OrganizationMenuProps) {
  const [open, setOpen] = useState(false)
  const [invite, setInvite] = useState(false)
  const name = organization?.name ?? 'Organization'
  const logo = organization?.logo ?? undefined
  return (
    <>
      <AnchoredPopover
        presentation='menu'
        label='Organization menu'
        anchor={anchor}
        open={open}
        onOpenChange={(next) => {
          if (next) onOpen?.()
          setOpen(next)
        }}
        trigger={{ label: name, iconLeft: { avatar: name, src: logo, organization: true } }}
      >
        <div className={styles.menu}>
          <ul className={styles.overview}>
            <ActivityRow
              readOnly
              leading={<Avatar name={name} src={logo} organization size='inline' decorative />}
              title={name}
              detail={
                organization ? plural(organization.memberCount, 'person', 'people') : undefined
              }
              actions={
                (!actions || actions.canInvite) && (
                  <Button
                    variant='outline'
                    onClick={() => {
                      setOpen(false)
                      setInvite(true)
                    }}
                  >
                    Invite
                  </Button>
                )
              }
            />
          </ul>
          <MenuItem
            label='Settings'
            icon='I116'
            onSelect={() => {
              setOpen(false)
              onSettings()
            }}
          />
        </div>
      </AnchoredPopover>
      {actions ? (
        invite && <InviteModal open={invite} onOpenChange={setInvite} />
      ) : (
        <Modal
          title='Invite people'
          open={invite}
          onOpenChange={setInvite}
          confirmLabel='Invite'
          confirmDisabled
        >
          <RecipientField
            label='Email addresses'
            name='recipients'
            placeholder='name@company.com'
          />
        </Modal>
      )}
    </>
  )
}
