import type { FolderExportData } from '@/lib/workflows/operations/import-export'
import type { FolderTreeNode, WorkflowFolder } from '@/stores/folders/types'

export function buildFolderTree(
  folders: Record<string, WorkflowFolder>,
  workspaceId: string
): FolderTreeNode[] {
  const workspaceFolders = Object.values(folders).filter(
    (folder) => folder.workspaceId === workspaceId
  )

  const buildTree = (parentId: string | null, level = 0): FolderTreeNode[] => {
    return workspaceFolders
      .filter((folder) => folder.parentId === parentId)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map((folder) => ({
        ...folder,
        children: buildTree(folder.id, level + 1),
        level,
      }))
  }

  return buildTree(null)
}

export function getFolderById(
  folders: Record<string, WorkflowFolder>,
  folderId: string
): WorkflowFolder | undefined {
  return folders[folderId]
}

export function getChildFolders(
  folders: Record<string, WorkflowFolder>,
  parentId: string | null
): WorkflowFolder[] {
  return Object.values(folders)
    .filter((folder) => folder.parentId === parentId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
}

/** The minimum a node must expose to be walked upward. */
export interface FolderAncestorNode {
  id: string
  parentId: string | null
}

/**
 * Root-first ancestor chain of `folderId`, that folder last. The one upward walk in the app —
 * every folder path, breadcrumb trail, and drop-target check goes through it.
 *
 * `lookup` rather than a fixed container because the folder index exists in three shapes
 * (a `Record` from `useFolderMap`, a `Map` built by `useFolderAncestors`, the Files tree's own
 * rows), and generic over the node so callers keep their own row type.
 *
 * Truncates at the first unresolvable link, returning what it walked. `visited` is not
 * defensive padding: the client folder map is written optimistically by `useReorderFolders`,
 * which sets `parentId` without validating the result, so a cycle is reachable in cache even
 * though the server rejects one. Without the guard this loops forever and hangs the tab.
 */
export function folderAncestorChain<T extends FolderAncestorNode>(
  folderId: string | null | undefined,
  lookup: (id: string) => T | undefined
): T[] {
  const chain: T[] = []
  const visited = new Set<string>()
  let currentId: string | null | undefined = folderId

  while (currentId && !visited.has(currentId)) {
    visited.add(currentId)
    const folder = lookup(currentId)
    if (!folder) break
    chain.unshift(folder)
    currentId = folder.parentId
  }

  return chain
}

/**
 * Root-first ancestor chain as folder objects — callers need the ids (cycle checks, expanding
 * each ancestor), not just the names, which is why this is distinct from the string-returning
 * `getFolderPath` in `@/hooks/queries/utils/folder-tree`.
 */
export function getFolderPath(
  folders: Record<string, WorkflowFolder>,
  folderId: string
): WorkflowFolder[] {
  return folderAncestorChain(folderId, (id) => folders[id])
}

/**
 * Ancestor folder names, root-first — `undefined` at the workspace root. Search
 * rows key their memo comparison on this, so the empty case must be `undefined`
 * rather than an empty array.
 */
export function getFolderPathNames(
  folders: Record<string, WorkflowFolder>,
  folderId: string | null | undefined
): string[] | undefined {
  if (!folderId) return undefined
  const names = getFolderPath(folders, folderId).map((folder) => folder.name)
  return names.length > 0 ? names : undefined
}

interface CollectedWorkflow {
  id: string
  folderId: string | null
}

/**
 * Recursively collects all workflows within a folder and its subfolders, in workflow order then
 * subfolder order.
 */
export function collectWorkflowsInFolder(
  folderId: string,
  workflows: ReadonlyArray<{ id: string; folderId?: string | null }>,
  folders: ReadonlyArray<{ id: string; parentId: string | null }>
): CollectedWorkflow[] {
  const collectedWorkflows: CollectedWorkflow[] = []

  for (const workflow of workflows) {
    if (workflow.folderId === folderId) {
      collectedWorkflows.push({ id: workflow.id, folderId: workflow.folderId ?? null })
    }
  }

  for (const folder of folders) {
    if (folder.parentId === folderId) {
      const childWorkflows = collectWorkflowsInFolder(folder.id, workflows, folders)
      collectedWorkflows.push(...childWorkflows)
    }
  }

  return collectedWorkflows
}

/**
 * The selected folders and everything under them, as a tree whose roots are the selected folders.
 * One selected along with a folder above it stays where it is inside that folder.
 */
export function collectSelectedFolders(
  selectedFolderIds: string[],
  folders: Record<string, WorkflowFolder>
): FolderExportData[] {
  const selected = new Set(selectedFolderIds)
  const collected: FolderExportData[] = []

  function collect(folder: WorkflowFolder, parentId: string | null) {
    collected.push({ id: folder.id, name: folder.name, parentId })
    for (const child of getChildFolders(folders, folder.id)) collect(child, folder.id)
  }

  for (const folderId of selectedFolderIds) {
    const folder = getFolderById(folders, folderId)
    if (!folder) continue
    const ancestors = folderAncestorChain(folder.parentId, (id) => folders[id])
    if (ancestors.some((ancestor) => selected.has(ancestor.id))) continue
    collect(folder, null)
  }

  return collected
}
