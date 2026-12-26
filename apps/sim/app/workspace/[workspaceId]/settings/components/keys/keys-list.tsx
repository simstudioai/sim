'use client'

import { type ReactNode, useState } from 'react'
import { EmptyLine } from '@sim/emcn'
import { SettingsList } from '@/components/settings/settings-list'
import { KeyRow } from '@/app/workspace/[workspaceId]/settings/components/keys/key-row'
import { RevokeKeyModal } from '@/app/workspace/[workspaceId]/settings/components/keys/revoke-key-modal'
import type { KeyDates } from '@/app/workspace/[workspaceId]/settings/components/keys/utils'

interface KeyListItem extends KeyDates {
  id: string
  name: string
  displayKey?: string
  /** What the key may do, as badges. */
  tags?: readonly string[]
  /** False for a viewer who may never revoke the key, which drops its Revoke. */
  canRevoke?: boolean
  /** Why revoking is paused (the connection is down): Revoke stays, disabled with it. */
  revokePausedReason?: string
}

interface KeysListProps<T extends KeyListItem> {
  /** Omit when the list is the page's only section. */
  title?: string
  /** What one key is called, such as `API key`: titles the revoke confirmation. */
  noun: string
  keys: readonly T[]
  /** Shows only the keys whose name contains it, or `No matching …` when keys exist but none do. */
  search?: string
  empty?: ReactNode
  /** Quiet buttons on the title line. */
  actions?: ReactNode
  /** What revoking breaks, when it is more specific than losing access. */
  revokeConsequence?: string
  /** Revokes the confirmed key. Handle its errors; the confirmation closes when it resolves. */
  onRevoke: (key: T) => Promise<unknown> | undefined
}

/**
 * The one list of keys: name, masked key, dates and tags, with Revoke in each row's ⋯, and the one
 * revoke confirmation. API keys, organization keys, Chat keys and SCIM tokens all render through
 * it; create with `CreateKeyModal`.
 */
export function KeysList<T extends KeyListItem>({
  title,
  noun,
  keys,
  search = '',
  empty,
  actions,
  revokeConsequence,
  onRevoke,
}: KeysListProps<T>) {
  const [revoking, setRevoking] = useState<T | null>(null)
  const term = search.trim().toLowerCase()
  const shown = term ? keys.filter((key) => key.name.toLowerCase().includes(term)) : keys

  return (
    <>
      {keys.length > 0 && shown.length === 0 ? (
        <EmptyLine>No matching {noun}s</EmptyLine>
      ) : (
        <SettingsList title={title} empty={empty} actions={actions}>
          {shown.map((key) => (
            <KeyRow
              key={key.id}
              name={key.name}
              displayKey={key.displayKey}
              tags={key.tags}
              createdAt={key.createdAt}
              lastUsed={key.lastUsed}
              expiresAt={key.expiresAt}
              onRevoke={key.canRevoke === false ? undefined : () => setRevoking(key)}
              revokeDisabledReason={key.revokePausedReason}
            />
          ))}
        </SettingsList>
      )}
      <RevokeKeyModal
        noun={noun}
        name={revoking?.name ?? null}
        consequence={revokeConsequence}
        onClose={() => setRevoking(null)}
        onConfirm={() => (revoking ? onRevoke(revoking) : undefined)}
      />
    </>
  )
}
