'use client'

import { type RefObject, useRef, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { MenuItem } from '@sim/emcn/menu'
import { Popover } from '@sim/emcn/popover'
import { RecipientField } from '@sim/emcn-platform/workspace-fields'
import dynamic from 'next/dynamic'
import styles from '@/app/(product)/_components/organization-menu/organization-menu.module.css'
import type { ShellData, ShellOrganizationActions } from '@/app/(product)/_lib/data/models/shell'
import { plural } from '@/app/(product)/_lib/shared/plural'

/** Lazy because its form reads real data, which a fixture session never loads. */
const OrganizationInviteModal = dynamic(
  () =>
    import('@/app/(product)/_components/invite-modal/invite-modal').then(
      (module) => module.OrganizationInviteModal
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
  // Invite closes the menu as it opens the dialog, so the dialog's opener is gone by the time it
  // closes; focus returns to the menu's trigger once the dialog has let go of it.
  const opener = useRef<Element | null>(null)
  const onInviteChange = (next: boolean) => {
    setInvite(next)
    if (next) return
    requestAnimationFrame(() => {
      if (opener.current instanceof HTMLElement) opener.current.focus()
    })
  }
  const name = organization?.name ?? 'Organization'
  const logo = organization?.logo ?? undefined
  return (
    <>
      <Popover
        presentation='menu'
        label='Organization menu'
        anchor={anchor}
        open={open}
        onOpenChange={(next, trigger) => {
          if (next) {
            opener.current = trigger ?? opener.current
            onOpen?.()
          }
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
      </Popover>
      {actions ? (
        invite && <OrganizationInviteModal open={invite} onOpenChange={onInviteChange} />
      ) : (
        <Dialog
          title='Invite people'
          open={invite}
          onOpenChange={onInviteChange}
          confirmLabel='Send invites'
          confirmDisabled
        >
          <RecipientField
            label='Email addresses'
            name='recipients'
            placeholder='name@company.com'
          />
        </Dialog>
      )}
    </>
  )
}
