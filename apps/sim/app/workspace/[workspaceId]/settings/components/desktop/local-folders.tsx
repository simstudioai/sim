'use client'

import type { LocalFilesystemMount, LocalFilesystemRequest } from '@sim/desktop-bridge'
import { ActivityRow, Chip, toast } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { deleteAction, openAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { useAllowedFolderAction, useAllowedFolders } from '@/hooks/queries/desktop-local-folders'

/** The folders Sim may read on this computer: add one, show one in the file manager, or forget it. */
export function LocalFolders() {
  const foldersQuery = useAllowedFolders()
  const { error, isFetching, refetch } = foldersQuery
  const folders = isBlockingQueryError(foldersQuery) ? undefined : foldersQuery.data
  const action = useAllowedFolderAction()
  const pending = action.isPending

  const run = (request: LocalFilesystemRequest, failure: string) =>
    action.mutate(request, {
      onSuccess: (refusal) => {
        if (refusal) toast.error(failure, { description: refusal })
      },
      onError: () => toast.error(failure),
    })

  const forget = (folder: LocalFilesystemMount) =>
    deleteAction(
      () => run({ operation: 'forget_mount', uri: folder.uri }, "Couldn't forget the folder"),
      { label: 'Forget', disabled: pending }
    )

  return (
    <SettingsList
      title='Allowed folders'
      empty={folders ? 'No folders yet' : undefined}
      actions={
        folders ? (
          <Chip
            leftIcon={Plus}
            disabled={pending}
            onClick={() => run({ operation: 'mount_directory' }, "Couldn't add the folder")}
          >
            Add folder
          </Chip>
        ) : undefined
      }
      status={
        error ? (
          <SettingsQueryErrorState
            error={error}
            fallback="Couldn't load allowed folders"
            isRetrying={isFetching}
            onRetry={() => void refetch()}
          />
        ) : undefined
      }
    >
      {folders?.available.map((folder) => (
        <ActivityRow
          key={folder.id}
          readOnly
          title={folder.name}
          actions={
            <SettingsRowActions
              subject={folder.name}
              actions={[
                openAction(
                  () =>
                    run({ operation: 'reveal_mount', uri: folder.uri }, "Couldn't show the folder"),
                  'Show folder',
                  { disabled: pending }
                ),
                forget(folder),
              ]}
            />
          }
        />
      ))}
      {folders?.unavailable.map((folder) => (
        <ActivityRow
          key={folder.id}
          readOnly
          disabled
          title={folder.name}
          detail='Unavailable'
          actions={<SettingsRowActions subject={folder.name} actions={[forget(folder)]} />}
        />
      ))}
    </SettingsList>
  )
}
