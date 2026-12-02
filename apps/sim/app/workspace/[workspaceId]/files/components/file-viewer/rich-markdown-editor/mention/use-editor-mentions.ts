import { useEffect, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { useMarkdownMentions } from './use-markdown-mentions'

interface UseEditorMentionsOptions {
  /** Whether a chip can Cmd/Ctrl-click to its resource. On for the file viewer, off in modal fields. */
  navigable?: boolean
  /** Force the `@` insertion menu off even with a workspace; existing tags still render. */
  disableTagging?: boolean
  /**
   * Offers the workspace's members in the menu. Set only where tagging a person notifies them
   * (the editor's `mentionMenu.onInsertPerson`), so elsewhere the menu lists only resources.
   */
  includePeople?: boolean
}

/**
 * Wires an editor's `@` mention menu to its workspace data: gates the menu on a workspace scope,
 * lazily fetches the data on the first open, searches files by what is typed after the `@`, and
 * feeds it into the menu's reactive store. Shared by
 * every editor surface that mounts the mention extension (the file editor and the modal field).
 */
export function useEditorMentions(
  editor: Editor | null,
  workspaceId: string | undefined,
  options?: UseEditorMentionsOptions
): void {
  const [active, setActive] = useState(false)
  const [query, setQuery] = useState('')
  const menu = useMarkdownMentions(workspaceId, {
    enabled: active,
    fileQuery: query,
    includePeople: options?.includePeople ?? false,
  })
  const navigable = options?.navigable ?? false
  const disableTagging = options?.disableTagging ?? false

  useEffect(() => {
    if (!editor) return
    const taggingOn = Boolean(workspaceId) && !disableTagging
    editor.storage.mentionMenu.enabled = taggingOn
    editor.storage.mentionMenu.navigable = navigable
    editor.storage.mentionMenu.onOpen = taggingOn ? () => setActive(true) : null
    editor.storage.mentionMenu.onQuery = taggingOn ? setQuery : null
    return () => {
      editor.storage.mentionMenu.onOpen = null
      editor.storage.mentionMenu.onQuery = null
    }
  }, [editor, workspaceId, navigable, disableTagging])

  useEffect(() => {
    editor?.storage.mentionMenu.store.set(menu)
  }, [editor, menu])
}
