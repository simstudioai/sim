'use client'

import { useState } from 'react'
import {
  MENTION_BROWSE_LIMIT,
  MENTION_SUGGESTION_LIMIT,
  type MentionFamily,
  type MentionRow,
} from '@/lib/api/contracts/organization-mentions'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import type { ChatContext } from '@/app/(product)/_lib/data/chat-types'
import { formatTimestamp } from '@/app/(product)/_lib/shared/time'
import {
  useMentionsFollowMutations,
  useOrganizationMentions,
  useWorkspaceMentions,
} from '@/hooks/queries/organization-mentions'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

/**
 * A family the pickers offer. Dashboards are not offered: the Platform has no page a dashboard opens
 * into.
 */
type OfferedFamily = Exclude<MentionFamily, 'dashboards'>

type OfferedRow = MentionRow & { family: OfferedFamily }

function isOffered(row: MentionRow): row is OfferedRow {
  return row.family !== 'dashboards'
}

/** The picker group each family lists under. */
const GROUPS: Record<OfferedFamily, string> = {
  workspaces: 'Workspaces',
  chats: 'Chats',
  tables: 'Tables',
  files: 'Files',
  file_folders: 'File folders',
  knowledge_bases: 'Knowledge bases',
  workflows: 'Workflows',
  logs: 'Logs',
  folders: 'Folders',
  skills: 'Skills',
}

/** A mention as the composer's picker lists it, with the context a pick attaches. */
interface MentionReference {
  id: string
  name: string
  context: ChatContext
  workspaceId?: string
  workspaceName?: string
  detail?: string
  family?: string
}

function mentionReference(row: OfferedRow): MentionReference {
  const owner = row.workspaceId
  const owned = (id: string, name: string) => ({
    id: owner ? `${owner}:${id}` : id,
    name,
    workspaceId: owner,
    workspaceName: row.workspaceName,
  })
  switch (row.family) {
    case 'workspaces':
      return {
        id: row.id,
        name: row.name,
        workspaceId: row.id,
        context: { kind: 'workspace', workspaceId: row.id, label: row.name },
      }
    case 'workflows':
      return {
        ...owned(row.id, row.name),
        context: { kind: 'workflow', workflowId: row.id, label: row.name, workspaceId: owner },
      }
    case 'skills':
      return {
        ...owned(row.id, row.name),
        detail: row.detail,
        context: { kind: 'skill', skillId: row.id, label: row.name, workspaceId: owner },
      }
    case 'chats':
      return {
        ...owned(row.id, row.name),
        context: { kind: 'past_chat', chatId: row.id, label: row.name, workspaceId: owner },
      }
    case 'tables':
      return {
        ...owned(row.id, row.name),
        context: { kind: 'table', tableId: row.id, label: row.name, workspaceId: owner },
      }
    case 'files':
      return {
        ...owned(row.id, row.name),
        context: { kind: 'file', fileId: row.id, label: row.name, workspaceId: owner },
      }
    case 'knowledge_bases':
      return {
        ...owned(row.id, row.name),
        context: { kind: 'knowledge', knowledgeId: row.id, label: row.name, workspaceId: owner },
      }
    case 'file_folders':
      return {
        ...owned(row.id, row.name),
        context: { kind: 'filefolder', fileFolderId: row.id, label: row.name, workspaceId: owner },
      }
    case 'folders':
      return {
        ...owned(row.id, row.name),
        family: row.folderFamily,
        context: { kind: 'folder', folderId: row.id, label: row.name, workspaceId: owner },
      }
    case 'logs': {
      // The name keeps the absolute time: it is saved with the chat, where an age goes stale.
      const name = `${row.workflowLabel ?? row.name} · ${formatTimestamp(Date.parse(row.createdAt ?? ''))}`
      const executionId = row.executionId ?? row.id
      return {
        ...owned(executionId, name),
        family: 'Logs',
        context: { kind: 'logs', executionId, label: name, workspaceId: owner },
      }
    }
  }
}

/** Whether the `/` list has landed, which a message naming a `/skill` waits for. */
export type SkillListStatus = 'pending' | 'landed' | 'failed'

/** Mention rows as the pickers list them, in groups by family. */
export function grouped(rows: readonly MentionRow[] | undefined) {
  const groups = new Map<string, MentionReference[]>()
  for (const row of rows ?? []) {
    if (!isOffered(row)) continue
    const group = GROUPS[row.family]
    const items = groups.get(group)
    const item = mentionReference(row)
    if (items) items.push(item)
    else groups.set(group, [item])
  }
  return [...groups].map(([group, items]) => ({ group, items }))
}

/**
 * The resource menu's reads: the organization's workspaces, each workspace's own resources once its
 * row opens, and the menu's own search, which the server answers. Nothing is read while `enabled`
 * is false.
 */
function useMentionBrowse(enabled: boolean, organizationId: string) {
  const [browseSearch, setBrowseSearch] = useState('')
  const [opened, setOpened] = useState<readonly string[]>([])
  const browseQuery = useSearchFilterValue(browseSearch, SEARCH_DEBOUNCE_MS).trim()
  const workspaces = useOrganizationMentions(
    organizationId,
    { query: '', family: 'workspaces', limit: MENTION_BROWSE_LIMIT },
    { enabled }
  )
  const resources = useWorkspaceMentions(organizationId, opened, { enabled })
  const browseMatches = useOrganizationMentions(
    organizationId,
    { query: browseQuery, limit: MENTION_SUGGESTION_LIMIT },
    { enabled: enabled && Boolean(browseQuery) }
  )
  const reads = new Map(opened.map((workspaceId, index) => [workspaceId, resources[index]]))
  const rows = [...(workspaces.data?.rows ?? [])]
  const browsePending: Record<string, 'loading' | 'failed'> = {}
  for (const workspace of workspaces.data?.rows ?? []) {
    const read = reads.get(workspace.id)
    if (read?.data) rows.push(...read.data.rows.filter((row) => row.family !== 'workspaces'))
    else browsePending[workspace.id] = read?.isError ? 'failed' : 'loading'
  }
  return {
    browse: grouped(browseSearch.trim() ? browseMatches.data?.rows : rows),
    browsePending,
    onBrowseWorkspace: (workspaceId: string) => {
      const read = reads.get(workspaceId)
      if (!read) setOpened((current) => [...current, workspaceId])
      else if (read.isError) void read.refetch()
    },
    onBrowseSearch: setBrowseSearch,
  }
}

/** Which of the composer's inventories the viewer has asked for so far. */
interface MentionInventoryWanted {
  /** The `@` matches and the resource menu, read once the viewer reaches for a resource. */
  resources: boolean
  /** Every skill for `/`, read once the draft holds a `/` token or a resource is reached for. */
  skills: boolean
}

/**
 * What the composer can mention across the viewer's workspaces in this organization, from one
 * server read per question: the `@` query's matches (the most recent rows when empty), every skill
 * for `/`, and the resource menu's workspaces, each opened workspace's resources, or its own search.
 * Each is read only once `wanted` asks for it, so a `/` alone reads no resource list.
 */
export function useMentionInventory(
  wanted: MentionInventoryWanted,
  organizationId: string,
  search: string
) {
  const query = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  useMentionsFollowMutations()
  const suggestions = useOrganizationMentions(
    organizationId,
    { query, limit: MENTION_SUGGESTION_LIMIT },
    { enabled: wanted.resources }
  )
  const skills = useOrganizationMentions(
    organizationId,
    { query: '', family: 'skills', limit: MENTION_BROWSE_LIMIT },
    { enabled: wanted.skills }
  )
  const browse = useMentionBrowse(wanted.resources, organizationId)
  const skillList: SkillListStatus = skills.data ? 'landed' : skills.isError ? 'failed' : 'pending'
  return {
    references: grouped(suggestions.data?.rows),
    referencesLoading:
      wanted.resources &&
      (suggestions.isPending || search.trim() !== query || suggestions.isFetching),
    skills: grouped(skills.data?.rows).flatMap(({ items }) => items),
    skillsLoading: wanted.skills && skills.isPending,
    skillList,
    ...browse,
  }
}
