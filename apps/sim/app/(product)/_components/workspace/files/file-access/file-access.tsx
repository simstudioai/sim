'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { DataTable, TableLabel } from '@sim/emcn/data-display'
import { Icon } from '@sim/emcn/icon'
import { OverflowText } from '@sim/emcn/overflow-text'
import { FailureNotice } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import styles from '@/app/(product)/_components/workspace/files/file-access/file-access.module.css'
import {
  type ShareAuthType,
  type ShareRecord,
  useFileShare,
  useUpsertFileShare,
  type WorkspaceFileRecord,
} from '@/app/(product)/_lib/data/files'
import { plural } from '@/app/(product)/_lib/shared/plural'

const ACCESS_LABEL: Record<ShareAuthType, string> = {
  public: 'Public link',
  password: 'Password',
  email: 'Email code',
  sso: 'SSO',
}

const LAST_ENTRY_REASON = 'Keep one address or domain, or unshare the file'

interface FileAccessProps {
  workspaceId: string
  file: WorkspaceFileRecord
  canEdit: boolean
}

type AccessRow =
  | { kind: 'link'; id: string; name: string; access: string }
  | { kind: 'entry'; id: string; name: string; access: string }

function accessRows(share: ShareRecord | null): AccessRow[] {
  if (!share?.isActive) return []
  if (share.authType === 'public' || share.authType === 'password')
    return [
      {
        kind: 'link',
        id: 'link',
        name:
          share.authType === 'password'
            ? 'Anyone with the link and password'
            : 'Anyone with the link',
        access: ACCESS_LABEL[share.authType],
      },
    ]
  return share.allowedEmails.map((entry) => ({
    kind: 'entry',
    id: entry,
    name: entry,
    access: ACCESS_LABEL[share.authType],
  }))
}

/**
 * A file's Access tab (docs/platform-brief.md L637): who its share reaches, in the credential
 * Access tab's DataTable. A link share is one row; an email or SSO share lists each allowed address
 * or domain. Removing addresses, one or a selection in a single share update, or unsharing asks
 * first; Share, at the end of the file's trail, opens the share flow.
 */
export function FileAccess({ workspaceId, file, canEdit }: FileAccessProps) {
  const share = useFileShare(workspaceId, file.id)
  const upsert = useUpsertFileShare()
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [removing, setRemoving] = useState<readonly AccessRow[] | null>(null)
  const saved = share.data ?? file.share ?? null
  const rows = share.isPending && !file.share ? [] : accessRows(saved)
  const selected = rows.filter((row) => selectedIds.includes(row.id))
  const unsharing = removing?.some((row) => row.kind === 'link')

  if (share.isError && !saved)
    return (
      <FailureNotice
        message={getErrorMessage(share.error, 'Sharing could not be loaded.')}
        retrying={share.isFetching}
        onRetry={() => void share.refetch()}
      />
    )

  return (
    <>
      <DataTable
        title='Access'
        titleHidden
        rowActions={canEdit}
        empty='Not shared yet'
        columns={[
          { key: 'name', label: 'Name', kind: 'text', primary: true },
          { key: 'access', label: 'Access', kind: 'status', width: 'compact' },
        ]}
        selection={
          canEdit
            ? {
                selectedIds: selected.map((row) => row.id),
                onChange: setSelectedIds,
                rowLabel: (row) => String(row.values.name ?? ''),
                actions: selected.some((row) => row.kind === 'link') ? (
                  <Button
                    iconLeft='I105'
                    variant='destructive'
                    onClick={() => setRemoving(selected)}
                  >
                    Unshare
                  </Button>
                ) : (
                  <Button
                    iconLeft='I105'
                    variant='destructive'
                    disabled={selected.length >= rows.length}
                    disabledReason={LAST_ENTRY_REASON}
                    onClick={() => setRemoving(selected)}
                  >
                    Remove access
                  </Button>
                ),
              }
            : undefined
        }
        rows={rows.map((row) => ({
          id: row.id,
          values: { name: row.name, access: row.access },
          cells: {
            name: (
              <TableLabel
                leading={
                  <span className={styles.mark}>
                    <Icon name={row.kind === 'link' ? 'link' : 'I133'} />
                  </span>
                }
              >
                {row.name}
              </TableLabel>
            ),
            access: (
              <span className={styles.detail}>
                <OverflowText text={row.access}>{row.access}</OverflowText>
              </span>
            ),
          },
          menu: canEdit
            ? {
                label: 'Manage access',
                actions: [
                  row.kind === 'link'
                    ? {
                        id: 'unshare',
                        label: 'Unshare',
                        icon: 'I105',
                        destructive: true,
                        onSelect: () => setRemoving([row]),
                      }
                    : {
                        id: 'remove',
                        label: 'Remove',
                        icon: 'I105',
                        destructive: true,
                        disabled: rows.length <= 1,
                        disabledReason: LAST_ENTRY_REASON,
                        onSelect: () => setRemoving([row]),
                      },
                ],
              }
            : undefined,
        }))}
      />
      <AlertDialog
        target={removing}
        onClose={() => setRemoving(null)}
        title={(targets) =>
          targets.some((target) => target.kind === 'link')
            ? 'Unshare file'
            : targets.length === 1
              ? `Remove ${targets[0].name}`
              : `Remove ${plural(targets.length, 'entry', 'entries')}`
        }
        description={(targets) =>
          targets.some((target) => target.kind === 'link')
            ? 'Anyone with the link will lose access'
            : 'They will no longer be able to open the shared link'
        }
        confirmLabel={unsharing ? 'Unshare' : 'Remove'}
        pendingLabel={unsharing ? 'Unsharing…' : 'Removing…'}
        onConfirm={async (targets) => {
          if (!saved) return
          if (
            targets.some((target) => target.kind === 'link') ||
            saved.authType === 'public' ||
            saved.authType === 'password'
          ) {
            await upsert.mutateAsync({ workspaceId, fileId: file.id, isActive: false })
            return setSelectedIds([])
          }
          const removed = new Set(targets.map((target) => target.id))
          const allowedEmails = saved.allowedEmails.filter((entry) => !removed.has(entry))
          if (!allowedEmails.length) throw new Error(LAST_ENTRY_REASON)
          await upsert.mutateAsync({
            workspaceId,
            fileId: file.id,
            isActive: true,
            authType: saved.authType,
            allowedEmails,
          })
          setSelectedIds((current) => current.filter((id) => !removed.has(id)))
        }}
      />
    </>
  )
}
