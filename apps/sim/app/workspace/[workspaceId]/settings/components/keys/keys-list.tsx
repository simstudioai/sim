'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow, Badge, ChipConfirmModal } from '@sim/emcn'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  formatKeyCaption,
  type KeyDates,
} from '@/app/workspace/[workspaceId]/settings/components/keys/utils'

interface KeyListItem extends KeyDates {
  id: string
  name: string
  displayKey?: string
  /** What the key may do, as badges. */
  tags?: readonly string[]
  /** False for a viewer who may never revoke the key, which drops its Revoke. */
  canRevoke?: boolean
}

interface KeysListProps<T extends KeyListItem> {
  /** Omit when the list is the page's only section. */
  title?: string
  /** What one key is called, such as `API key`: titles the revoke confirmation. */
  noun: string
  keys: readonly T[]
  /**
   * Shows only the keys whose name or masked key contains it, or `No matching …` when keys exist
   * but none do.
   */
  search?: string
  empty?: ReactNode
  /** Quiet buttons on the title line. */
  actions?: ReactNode
  /** What revoking breaks, when it is more specific than losing access. */
  revokeConsequence?: string
  /**
   * Revokes the confirmed key. Return the mutation's promise: the confirmation closes when it
   * resolves and stays open with the error when it rejects.
   */
  onRevoke: (key: T) => Promise<unknown>
}

/**
 * The one list of keys: each row shows the name over its masked key and dates, then tags, then
 * Revoke in a ⋯; plus the one revoke confirmation. API keys, organization keys, Chat keys and SCIM
 * tokens all render through it; create with `CreateKeyModal`.
 */
export function KeysList<T extends KeyListItem>({
  title,
  noun,
  keys,
  search = '',
  empty,
  actions,
  revokeConsequence = 'Anything using it loses access immediately.',
  onRevoke,
}: KeysListProps<T>) {
  const [revoking, setRevoking] = useState<T | null>(null)
  const term = search.trim().toLowerCase()
  const shown = term
    ? keys.filter(
        (key) =>
          key.name.toLowerCase().includes(term) ||
          key.displayKey?.toLowerCase().includes(term) === true
      )
    : keys

  return (
    <>
      <SettingsList
        title={title}
        empty={keys.length > 0 ? `No matching ${noun}s` : empty}
        actions={actions}
      >
        {shown.map((key) => {
          const caption = formatKeyCaption(key)
          return (
            <ActivityRow
              key={key.id}
              readOnly
              title={key.name}
              detail={key.displayKey ? `${key.displayKey} \u00b7 ${caption}` : caption}
              textMetadata={
                key.tags && key.tags.length > 0 ? (
                  <span className='flex items-center gap-2'>
                    {key.tags.map((tag) => (
                      <Badge key={tag}>{tag}</Badge>
                    ))}
                  </span>
                ) : undefined
              }
              actions={
                key.canRevoke === false ? undefined : (
                  <SettingsRowActions
                    subject={key.name}
                    actions={[deleteAction(() => setRevoking(key), { label: 'Revoke' })]}
                  />
                )
              }
            />
          )
        })}
      </SettingsList>
      <ChipConfirmModal
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null)
        }}
        title={`Revoke ${revoking?.name ?? noun}`}
        text={`It stops working. ${revokeConsequence} This cannot be undone`}
        confirm={{
          label: 'Revoke',
          onClick: () => (revoking ? onRevoke(revoking) : undefined),
          pendingLabel: 'Revoking…',
        }}
      />
    </>
  )
}
