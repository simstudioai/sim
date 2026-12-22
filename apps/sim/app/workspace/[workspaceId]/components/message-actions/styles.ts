import { QUIET_TEXT_CLASS } from '@/components/ui/activity-status'

/** Shown while the message's `group/msg` row is hovered or focused; always shown on touch. */
export const MESSAGE_HOVER_REVEAL_CLASS =
  '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/msg:opacity-100 [@media(hover:hover)]:group-hover/msg:opacity-100'
export const MESSAGE_ACTION_ICON_CLASS = 'size-[14px]'
export const MESSAGE_ACTION_BUTTON_CLASS = `flex size-6 items-center pointer-coarse:size-[44px] justify-center rounded-[6px] ${QUIET_TEXT_CLASS} transition-colors hover-hover:bg-[var(--surface-hover)] focus-visible:outline-hidden`
