'use client'

import { isValidElement, type ReactElement, type ReactNode, type RefObject } from 'react'
import { Popover as BasePopover } from '@base-ui/react/popover'
import { Button, type ButtonIcon } from '#emcn/components/button/button'
import { ButtonSlot } from '#emcn/components/button/trigger-slot'
import type { IconName } from '#emcn/components/icon/icon'
import popup from '#emcn/components/menu/popup.shared.module.css'
import { usePopoverContainer } from '#emcn/components/menu/use-popover-container'
import { useScrollEdges } from '#emcn/components/scroll-area/use-scroll-edges'
import { registry } from '#emcn/styles/registry'

type PopoverProps = {
  label: string
  /** The trigger's name, where it differs from the popover it opens. */
  triggerLabel?: string
  /** Rows at every menu's one width, a panel of controls, or a few marks at their own width. */
  presentation: 'menu' | 'panel' | 'fit'
  anchor: RefObject<HTMLElement | null>
  children: ReactNode
  open: boolean
  onOpenChange: (open: boolean, trigger?: Element) => void
} & (
  | {
      /**
       * A labelled trigger button; with `width: 'full'` it fills its row, as the sidebar's menus do.
       * The workflow canvas, which keeps the legacy editor's pixels, passes its own button instead.
       */
      trigger:
        | {
            label: string
            iconLeft?: ButtonIcon
            iconRight?: IconName
            width?: 'wrap' | 'full'
          }
        | ReactElement
      icon?: never
    }
  | { trigger?: never; icon: IconName }
)

export function Popover({
  label,
  triggerLabel = label,
  presentation,
  trigger,
  icon,
  anchor,
  children,
  open,
  onOpenChange,
}: PopoverProps) {
  const scrollEdges = useScrollEdges<HTMLDivElement>()
  const portal = usePopoverContainer()
  return (
    <BasePopover.Root
      open={open}
      onOpenChange={(next, details) => onOpenChange(next, details.trigger)}
    >
      {icon ? (
        <ButtonSlot.Provider value={{ render: <BasePopover.Trigger ref={portal.trigger} /> }}>
          <Button label={label} iconLeft={icon} />
        </ButtonSlot.Provider>
      ) : isValidElement(trigger) ? (
        <BasePopover.Trigger ref={portal.trigger} render={trigger} aria-label={triggerLabel} />
      ) : (
        <ButtonSlot.Provider
          value={{ render: <BasePopover.Trigger ref={portal.trigger} aria-label={triggerLabel} /> }}
        >
          <Button width={trigger.width} iconLeft={trigger.iconLeft} iconRight={trigger.iconRight}>
            {trigger.label}
          </Button>
        </ButtonSlot.Provider>
      )}
      {portal.container && (
        <BasePopover.Portal container={portal.container}>
          <BasePopover.Positioner
            className={popup.positioner}
            align='start'
            anchor={anchor}
            sideOffset={registry.offsetPopup}
            // Under the sidebar's 8px inset: Base UI flips alignment at its padding plus 1px, so
            // an 8px padding would flip a menu anchored to the sidebar's edge to the other side.
            collisionPadding={registry.insetPopup}
            // A panel is wide enough that flipping would land it over the sidebar, so it slides.
            collisionAvoidance={presentation === 'panel' ? { align: 'shift' } : undefined}
            positionMethod='fixed'
          >
            <BasePopover.Popup
              ref={scrollEdges}
              className={popup.panel}
              data-presentation={presentation}
              aria-label={label}
              data-material='floating'
              data-elevation='menu'
            >
              {children}
            </BasePopover.Popup>
          </BasePopover.Positioner>
        </BasePopover.Portal>
      )}
    </BasePopover.Root>
  )
}
