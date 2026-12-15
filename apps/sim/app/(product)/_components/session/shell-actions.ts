import { useState } from 'react'
import { SIM_DOCS_URL, SIM_SITE_URL } from '@sim/utils/site'
import { useChatChanges } from '@/app/(product)/_components/session/chat-changes'
import type {
  ShellActions,
  ShellChat,
  ShellData,
  ShellHelp,
} from '@/app/(product)/_lib/data/models/shell'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { requestSettingsLeave } from '@/app/(product)/_lib/data/settings-guard'
import type { ShellSession } from '@/app/(product)/_lib/data/shell-context'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

const SESSION_HELP: ShellHelp = {
  documentationUrl: SIM_DOCS_URL,
  downloadUrl: `${SIM_SITE_URL}/api/desktop/update/download`,
}

/**
 * Example data's shell: its data with the chat and pin edits this interface session keeps, and the
 * actions that make them. Nothing is behind them.
 */
export function useSessionShell(data: ShellData): ShellSession {
  const changes = useChatChanges()
  const scope = useSurfaceScope()
  const [workspacePins, setWorkspacePins] = useState<Record<string, boolean>>({})
  const [chatPins, setChatPins] = useState<Record<string, boolean>>({})
  const workspaces = data.workspaces.map((item) => ({
    ...item,
    isPinned: workspacePins[item.id] ?? item.isPinned,
  }))
  const sourceChats: ShellChat[] = [...changes.created, ...data.chats]
  const chats = sourceChats
    .filter((item) => !changes.isRemoved(item.id))
    .map((item) => ({
      ...item,
      title: changes.titleFor(item.id, item.title),
      isPinned: chatPins[item.id] ?? item.isPinned,
    }))
  const actions: ShellActions = {
    workspaces: {
      setPinned: (id, pinned) => setWorkspacePins((previous) => ({ ...previous, [id]: pinned })),
    },
    chats: {
      setPinned: (id, pinned) => setChatPins((previous) => ({ ...previous, [id]: pinned })),
      rename: async (id, title) => changes.rename(id, title),
      remove: async (ids) => {
        for (const id of ids) changes.archive(id)
        return { removedIds: ids }
      },
    },
    help: SESSION_HELP,
    requestLeave: requestSettingsLeave,
    settingsLanding: surfaceHref(scope, '/home'),
  }
  return { data: { ...data, chats, workspaces }, actions }
}
