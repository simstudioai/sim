import { useMemo } from 'react'
import { isIntegrationUsable } from '@/lib/integrations/access'
import type { MentionMenuData } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/mention/mention-store'
import { listIntegrations } from '@/blocks/integration-matcher'
import { useKnowledgeBasesQuery } from '@/hooks/queries/kb/knowledge'
import { useSkills } from '@/hooks/queries/skills'
import { useTablesList } from '@/hooks/queries/tables'
import { useWorkflows } from '@/hooks/queries/workflows'
import { useWorkspaceMembersQuery } from '@/hooks/queries/workspace'
import { useWorkspaceFileFolders } from '@/hooks/queries/workspace-file-folders'
import { useWorkspaceFilePickerOptions } from '@/hooks/queries/workspace-files'
import { useIntegrationAccess } from '@/hooks/use-integration-access'
import { mentionIcon } from './mention-icon'
import type { MentionItem } from './types'

/**
 * Aggregates the workspace-scoped entities the `@` menu can reference, composing the canonical
 * per-resource React Query hooks (never the chat-coupled `useAvailableResources` aggregator). All
 * queries stay disabled until `enabled` flips true — the host activates it on the first `@` trigger —
 * so a markdown field that never opens the menu fetches nothing.
 *
 * Files are the one family not listed whole: the menu offers the most recently updated, and once
 * `fileQuery` (the text after the `@`) settles, the files whose names match it anywhere.
 */
const NO_MENTION_ITEMS: MentionItem[] = []

export function useMarkdownMentions(
  workspaceId: string | undefined,
  options: { enabled: boolean; fileQuery?: string; includePeople?: boolean }
): MentionMenuData {
  const active = options.enabled && Boolean(workspaceId)
  // When inactive, `ws` is undefined and `wsStr` is '' so every query stays disabled until the first
  // `@`: the hooks that expose an `enabled` option get it explicitly; the rest (which take no options)
  // self-gate internally on the falsy workspaceId — both empty string and undefined read as disabled.
  const ws = active ? workspaceId : undefined
  const wsStr = ws ?? ''

  const {
    files,
    matchedQuery,
    isPending: filesPending,
  } = useWorkspaceFilePickerOptions(wsStr, options.fileQuery ?? '', {
    enabled: active,
  })
  const folders = useWorkspaceFileFolders(wsStr, 'active')
  const tables = useTablesList(ws, 'active')
  const knowledgeBases = useKnowledgeBasesQuery(ws, { enabled: active })
  const workflows = useWorkflows(ws)
  const skills = useSkills(wsStr)
  const members = useWorkspaceMembersQuery(options.includePeople ? ws : undefined)
  const { getAccess: getIntegrationAccess } = useIntegrationAccess(workspaceId, { enabled: active })

  // Rebuilt only when the access policy changes, never on a resource refetch.
  const integrationItems = useMemo<MentionItem[]>(() => {
    if (!active) return []
    return listIntegrations()
      .filter((integration) => isIntegrationUsable(getIntegrationAccess(integration.blockType)))
      .map((integration) => ({
        kind: 'integration',
        id: integration.blockType,
        label: integration.name,
        group: 'Integrations',
        icon: mentionIcon('integration', integration.blockType),
      }))
  }, [active, getIntegrationAccess])

  const items = useMemo(() => {
    if (!active) return NO_MENTION_ITEMS
    const items: MentionItem[] = []

    for (const member of members.data ?? [])
      items.push({
        kind: 'user',
        id: member.userId,
        label: member.name,
        group: 'People',
        icon: mentionIcon('user', member.userId),
      })
    for (const file of files ?? [])
      items.push({
        kind: 'file',
        id: file.id,
        label: file.name,
        group: 'Files',
        icon: mentionIcon('file', file.id, file.name),
        ...(matchedQuery ? { matchedQuery } : {}),
      })
    for (const folder of folders.data ?? [])
      items.push({
        kind: 'folder',
        id: folder.id,
        label: folder.name,
        group: 'Folders',
        icon: mentionIcon('folder', folder.id),
      })
    for (const table of tables.data ?? [])
      items.push({
        kind: 'table',
        id: table.id,
        label: table.name,
        group: 'Tables',
        icon: mentionIcon('table', table.id),
      })
    for (const kb of knowledgeBases.data ?? [])
      items.push({
        kind: 'knowledge',
        id: kb.id,
        label: kb.name,
        group: 'Knowledge bases',
        icon: mentionIcon('knowledge', kb.id),
      })
    for (const workflow of workflows.data ?? [])
      items.push({
        kind: 'workflow',
        id: workflow.id,
        label: workflow.name,
        group: 'Workflows',
        icon: mentionIcon('workflow', workflow.id),
      })
    for (const skill of skills.data ?? [])
      items.push({
        kind: 'skill',
        id: skill.id,
        label: skill.name,
        group: 'Skills',
        icon: mentionIcon('skill', skill.id),
      })
    items.push(...integrationItems)

    return items
  }, [
    active,
    members.data,
    files,
    matchedQuery,
    folders.data,
    tables.data,
    knowledgeBases.data,
    workflows.data,
    skills.data,
    integrationItems,
  ])
  /** Files still answering an older query (or none yet) keep the menu from reading as empty. */
  const pending = active && filesPending
  return useMemo(() => ({ items, filesPending: pending }), [items, pending])
}
