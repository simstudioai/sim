'use client'

import { useState } from 'react'
import { DataTable, TableLabel } from '@sim/emcn/data-display'
import { Icon } from '@sim/emcn/icon'
import { ConfirmDialog } from '@sim/emcn/modal/confirm-dialog'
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

const ACCESS_LABEL: Record<ShareAuthType, string> = {
  public: 'Public link',
  password: 'Password',
  email: 'Email code',
  sso: 'SSO',
}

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
 * or domain. Removing an address or unsharing asks first; Invite, in the file's subject row, opens
 * the share flow.
 */
export function FileAccess({ workspaceId, file, canEdit }: FileAccessProps) {
  const share = useFileShare(workspaceId, file.id)
  const upsert = useUpsertFileShare()
  const [removing, setRemoving] = useState<AccessRow | null>(null)
  const saved = share.data ?? file.share ?? null
  const rows = share.isPending && !file.share ? [] : accessRows(saved)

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
                label: `Manage access for ${row.name}`,
                actions: [
                  row.kind === 'link'
                    ? {
                        id: 'unshare',
                        label: 'Unshare',
                        destructive: true,
                        onSelect: () => setRemoving(row),
                      }
                    : {
                        id: 'remove',
                        label: 'Remove',
                        destructive: true,
                        disabled: rows.length <= 1,
                        disabledReason: 'Keep one address or domain, or unshare the file.',
                        onSelect: () => setRemoving(row),
                      },
                ],
              }
            : undefined,
        }))}
      />
      <ConfirmDialog
        target={removing}
        onClose={() => setRemoving(null)}
        title={(target) => (target.kind === 'link' ? 'Unshare file' : `Remove ${target.name}`)}
        description={(target) =>
          target.kind === 'link'
            ? 'Anyone with the link will lose access.'
            : 'They will no longer be able to open the shared link.'
        }
        confirmLabel={removing?.kind === 'link' ? 'Unshare' : 'Remove'}
        pendingLabel={removing?.kind === 'link' ? 'Unsharing…' : 'Removing…'}
        onConfirm={async (target) => {
          if (!saved) return
          if (
            target.kind === 'link' ||
            saved.authType === 'public' ||
            saved.authType === 'password'
          )
            await upsert.mutateAsync({ workspaceId, fileId: file.id, isActive: false })
          else
            await upsert.mutateAsync({
              workspaceId,
              fileId: file.id,
              isActive: true,
              authType: saved.authType,
              allowedEmails: saved.allowedEmails.filter((entry) => entry !== target.id),
            })
        }}
      />
    </>
  )
}
