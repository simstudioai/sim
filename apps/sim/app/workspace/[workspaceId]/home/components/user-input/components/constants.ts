import { terminalIdFromResourceId } from '@/lib/terminal/resource-id'
import type {
  MothershipResource,
  MothershipResourceType,
} from '@/app/workspace/[workspaceId]/home/types'
import type { ChatContext } from '@/stores/panel'

export interface PlusMenuHandle {
  /** Opens the menu anchored at a viewport position (caret or trigger rect). */
  open: (anchor: { left: number; top: number }, options?: { mention?: boolean }) => void
  close: () => void
  moveActive: (delta: number) => void
  /**
   * Confirms the highlighted candidate.
   *
   * - `selected` — a candidate was inserted.
   * - `empty` — the lists are loaded and nothing matches, so the caller should
   *   let the key through (Enter submits, Tab does its default).
   * - `hydrating` — the lists are still loading, so "nothing matches" is not yet
   *   knowable. The caller must swallow the key rather than submit a message
   *   with the mention left as raw text.
   */
  selectActive: () => 'selected' | 'empty' | 'hydrating'
}

/**
 * Maps a {@link MothershipResource} (resource-picker domain) to a
 * {@link ChatContext} (chat-input domain). Keyed by `MothershipResourceType`
 * so adding a new resource type fails compilation here until a conversion is
 * supplied — preventing silent drift between the two taxonomies.
 */
// A browser resource is one live page and a terminal resource one live shell,
// so each id is a precise pointer the agent can act on directly.
const RESOURCE_TO_CONTEXT: Record<
  MothershipResourceType,
  (resource: MothershipResource) => ChatContext | null
> = {
  /** A saved query is panel state, not document evidence or an attachable resource. */
  search: () => null,
  sources: () => null,
  browser: (r) => ({ kind: 'browser_tab', tabId: r.id, label: r.title }),
  terminal: (r) => ({
    kind: 'terminal_tab',
    terminalId: terminalIdFromResourceId(r.id),
    label: r.title,
  }),
  workflow: (r) => ({ kind: 'workflow', workflowId: r.id, label: r.title }),
  knowledgebase: (r) => ({ kind: 'knowledge', knowledgeId: r.id, label: r.title }),
  table: (r) => ({
    kind: 'table',
    tableId: r.id,
    label: r.title,
    ...(r.viewId ? { viewId: r.viewId } : {}),
  }),
  dashboard: (r) => ({ kind: 'dashboard', dashboardId: r.id, label: r.title }),
  /** Sim reads a test through its file, `tests/<name>.test.js`, not a chat context. */
  test: () => null,
  file: (r) => ({ kind: 'file', fileId: r.id, label: r.title }),
  folder: (r) => ({ kind: 'folder', folderId: r.id, label: r.title }),
  filefolder: (r) => ({ kind: 'filefolder', fileFolderId: r.id, label: r.title }),
  task: (r) => ({ kind: 'past_chat', chatId: r.id, label: r.title }),
  // Context reads use execution identity; panel reads use the log row id.
  // The saved resource address retains both across chat hydration.
  log: (r) => ({ kind: 'logs', executionId: r.executionId ?? r.id, label: r.title }),
  integration: (r) => ({ kind: 'integration', blockType: r.id, label: r.title }),
  generic: (r) => ({ kind: 'docs', label: r.title }),
}

export function mapResourceToContext(resource: MothershipResource): ChatContext | null {
  return RESOURCE_TO_CONTEXT[resource.type](resource)
}
