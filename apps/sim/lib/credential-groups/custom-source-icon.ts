import type { ComponentType } from 'react'
import { McpIcon } from '@/components/icons'
import { makeImageIcon } from '@/blocks/custom/custom-block-icon'

/** A custom source's uploaded icon, or the MCP icon when it has none. */
export function getCustomSourceIcon(
  iconUrl: string | null | undefined
): ComponentType<{ className?: string }> {
  return iconUrl ? makeImageIcon(iconUrl) : McpIcon
}
