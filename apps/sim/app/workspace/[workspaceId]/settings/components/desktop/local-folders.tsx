'use client'

import type { LocalFilesystemMount, LocalFilesystemRequest } from '@sim/desktop-bridge'
import { ActivityRow, Chip, type MenuCommand, toast } from '@sim/emcn'
import { Plus, X } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { readableData } from '@/lib/api/client/errors'
import { openAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useAllowedFolderAction, useAllowedFolders } from '@/hooks/queries/desktop-local-folders'

/** The folders Sim may read on this computer: add one, show one in the file manager, or forget it. */
export function LocalFolders() {
  const foldersQuery = useAllowedFolders()
  const { error, isFetching, refetch } = foldersQuery
  const folders = readableData(foldersQuery)
  const action = useAllowedFolderAction()
  const pending = action.isPending

  const run = (request: LocalFilesystemRequest, failure: string) =>
    action.mutate(request, {
      onSuccess: (refusal) => {
        if (refusal) toast.error(failure, { description: refusal })
      },
      onError: () => toast.error(failure),
    })

  /** Not destructive: forgetting withdraws Sim's access, and Add folder grants it again. */
  const forget = (folder: LocalFilesystemMount): MenuCommand => ({
    label: 'Forget',
    icon: X,
    disabled: pending,
    onSelect: () =>
      run({ operation: 'forget_mount', uri: folder.uri }, "Couldn't forget the folder"),
  })

  if (!folders) {
    return error ? (
      <QueryLoadError
        query={{ error, isFetching, refetch }}
        fallback="Couldn't load allowed folders"
      />
    ) : null
  }

  return (
    <SettingsList
      title='Allowed folders'
      empty='No folders yet'
      actions={
        <Chip
          leftIcon={Plus}
          disabled={pending}
          onClick={() => run({ operation: 'mount_directory' }, "Couldn't add the folder")}
        >
          Add folder
        </Chip>
      }
      status={
        error ? (
          <QueryLoadError
            query={{ error, isFetching, refetch }}
            fallback="Couldn't load allowed folders"
          />
        ) : undefined
      }
    >
      {folders.available.map((folder) => (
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
      {folders.unavailable.map((folder) => (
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
