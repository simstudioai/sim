'use client'

import { ActivityRow, Badge } from '@sim/emcn'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  formatKeyCaption,
  type KeyDates,
} from '@/app/workspace/[workspaceId]/settings/components/keys/utils'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'

interface KeyRowProps extends KeyDates {
  name: string
  /** The masked key under the name. */
  displayKey?: string
  /** What the key may do, as badges before the dates. */
  tags?: readonly string[]
  /** Omit for a viewer who may never revoke the key: the row then has no action lane. */
  onRevoke?: () => void
  /** Why Revoke is unavailable right now (editing paused); it stays, disabled with it. */
  revokeDisabledReason?: string
}

/**
 * The one key row: name over its masked key and its dates, then tags, then Revoke in a ⋯, on one
 * line in the 700px column. Every key list in settings renders this.
 */
export function KeyRow({
  name,
  displayKey,
  tags,
  onRevoke,
  revokeDisabledReason,
  createdAt,
  lastUsed,
  expiresAt,
}: KeyRowProps) {
  const caption = formatKeyCaption({ createdAt, lastUsed, expiresAt })
  const keyLine = (
    <span className='flex min-w-0 items-center gap-1'>
      {displayKey && <span className='shrink-0 whitespace-nowrap'>{displayKey}</span>}
      <span className='min-w-0 truncate'>
        {displayKey && '\u00b7 '}
        {caption}
      </span>
    </span>
  )
  return (
    <ActivityRow
      readOnly
      title={name}
      detail={keyLine}
      textMetadata={
        tags && tags.length > 0 ? (
          <span className='flex items-center gap-2'>
            {tags.map((tag) => (
              <Badge key={tag}>{tag}</Badge>
            ))}
          </span>
        ) : undefined
      }
      actions={
        onRevoke ? (
          <SettingsRowActions
            subject={name}
            actions={[
              deleteAction(onRevoke, {
                label: 'Revoke',
                disabled: Boolean(revokeDisabledReason),
                disabledReason: revokeDisabledReason,
              }),
            ]}
          />
        ) : undefined
      }
    />
  )
}
