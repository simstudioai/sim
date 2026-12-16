'use client'

import { CommandPalette } from '@sim/emcn/command-palette'
import { DialogPopup } from '@sim/emcn/dialog/popup'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { workspaceEntry } from '@/lib/navigation/paths'
import { toast } from '@/lib/toast/sink'
import { useRegisteredPageCommands } from '@/app/(product)/_components/command-menu/page-commands'
import { useComposerHost } from '@/app/(product)/_components/session/composer-host'
import type { CommandSearch } from '@/app/(product)/_lib/data/models/search'
import type { ShellChat, ShellData } from '@/app/(product)/_lib/data/models/shell'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import type { ShellDestination } from '@/app/(product)/_lib/shared/shell'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

/** Marks a page command's value apart from the hrefs every other entry navigates to. */
const COMMAND_PREFIX = 'command:'

interface CommandMenuProps {
  open: boolean
  onClose: () => void
  navigate: (href: string) => void
  chats: readonly ShellChat[]
  workspaces: ShellData['workspaces']
  destinations: readonly ShellDestination[]
}

/**
 * Command K: the platform's pages, workspaces and chats, filtered as the viewer types. Tab switches
 * it to Sim Search and searches the text at once, as Enter does on text none of them match; the
 * links list with Copy link and Summarize.
 */
export function CommandMenu({
  open,
  onClose,
  navigate,
  chats,
  workspaces,
  destinations,
}: CommandMenuProps) {
  const scope = useSurfaceScope()
  const pageCommands = useRegisteredPageCommands()
  const host = useComposerHost()
  const search = host.useCommandSearch()
  const { copy } = useClipboard()

  function searchActions(search: CommandSearch, row: CommandSearch['rows'][number]) {
    const summarize = search.summarize
    return [
      {
        id: 'copy',
        label: 'Copy link',
        icon: 'I006' as const,
        onSelect: () =>
          void copy(row.url).then((copied) => {
            if (!copied) toast.error('Failed to copy link')
          }),
      },
      ...(summarize
        ? [
            {
              id: 'summarize',
              label: 'Summarize',
              icon: 'sparkles' as const,
              onSelect: () => {
                onClose()
                summarize(row)
              },
            },
          ]
        : []),
    ]
  }

  return (
    <DialogPopup label='Search' presentation='command' open={open} onClose={onClose}>
      <CommandPalette
        label='Search the platform'
        onSelect={(value) => {
          const command = value.startsWith(COMMAND_PREFIX)
            ? pageCommands.find((item) => `${COMMAND_PREFIX}${item.id}` === value)
            : undefined
          if (!command) return navigate(value)
          onClose()
          command.run()
        }}
        search={
          search
            ? {
                label: 'Search your company’s knowledge',
                query: search.query,
                status: search.status,
                emptyLabel: search.emptyLabel,
                results: search.rows.map((row) => ({
                  id: row.id,
                  label: row.title,
                  actions: searchActions(search, row),
                })),
                onSearch: search.submit,
                onOpen: (result) => {
                  const row = search.rows.find((entry) => entry.id === result.id)
                  if (row) search.open(row)
                },
              }
            : undefined
        }
        groups={[
          {
            label: 'This page',
            items: pageCommands.map((item) => ({
              id: item.id,
              label: item.label,
              value: `${COMMAND_PREFIX}${item.id}`,
            })),
          },
          {
            /** Settings is no sidebar destination (L199), but the palette reaches it after Home. */
            items: destinations.flatMap((item) =>
              item.id === 'home'
                ? [
                    item,
                    {
                      id: 'settings',
                      label: 'Settings',
                      icon: 'I116' as const,
                      value: surfaceHref(scope, '/settings'),
                    },
                  ]
                : [item]
            ),
          },
          {
            label: 'Workspaces',
            items: workspaces.map((item) => ({
              id: item.id,
              label: item.name,
              value: item.href ?? workspaceEntry(item.id),
            })),
          },
          {
            label: 'Chats',
            items: chats.map((item) => ({
              id: item.id,
              label: item.title,
              value: item.href ?? surfaceHref(scope, `/chat/${item.id}`),
            })),
          },
        ]}
      />
    </DialogPopup>
  )
}
