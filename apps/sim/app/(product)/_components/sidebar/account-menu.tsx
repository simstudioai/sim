'use client'

import { type RefObject, useState } from 'react'
import { MenuItem } from '@sim/emcn/menu/action-menu'
import { AnchoredPopover } from '@sim/emcn/menu/anchored-popover'

interface AccountMenuProps {
  anchor: RefObject<HTMLElement | null>
  name: string
  image?: string | null
  onSettings: () => void
  onSignOut: () => void
  onOpen?: () => void
}

/** The viewer's photo and name at the foot of the sidebar, opening Settings and Sign out (L201). */
export function AccountMenu({
  anchor,
  name,
  image,
  onSettings,
  onSignOut,
  onOpen,
}: AccountMenuProps) {
  const [open, setOpen] = useState(false)
  return (
    <AnchoredPopover
      presentation='menu'
      label='Account menu'
      triggerLabel={name}
      anchor={anchor}
      open={open}
      onOpenChange={(next) => {
        if (next) onOpen?.()
        setOpen(next)
      }}
      trigger={{ label: name, iconLeft: { avatar: name, src: image ?? undefined } }}
    >
      <MenuItem
        label='Settings'
        icon='I116'
        onSelect={() => {
          setOpen(false)
          onSettings()
        }}
      />
      <MenuItem
        label='Sign out'
        icon='I132'
        onSelect={() => {
          setOpen(false)
          onSignOut()
        }}
      />
    </AnchoredPopover>
  )
}
