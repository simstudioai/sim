import { workspaceResourcePath, type WorkspaceResourceType } from '@/lib/resources'
import type { MentionKind } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/mention/types'

/**
 * The link scheme for `@`-mention links — `[label](sim:<kind>/<id>)`. Matches the chat composer's
 * portable chip format (`chip-clipboard-codec.ts`), so a mention authored here is parseable there.
 */
export const SIM_LINK_SCHEME = 'sim'

/** Builds the link target for a mention of `kind`/`id`. */
export function toSimHref(kind: string, id: string): string {
  return `${SIM_LINK_SCHEME}:${kind}/${id}`
}

/**
 * The resource page each mention kind opens. Integrations are intentionally non-navigable — a
 * mention's id is a block *type* (`gmail_v2`), which maps to zero-or-many credentials, so the chip
 * stays display-only.
 */
const MENTION_RESOURCE_TYPES: Record<MentionKind, WorkspaceResourceType | null> = {
  file: 'file',
  folder: 'filefolder',
  table: 'table',
  knowledge: 'knowledgebase',
  workflow: 'workflow',
  skill: 'skill',
  integration: null,
}

/** Resolves the in-app route for a clicked `sim:` mention, or `null` when its kind has none. */
export function simLinkPath(workspaceId: string, kind: string, id: string): string | null {
  const type = Object.hasOwn(MENTION_RESOURCE_TYPES, kind)
    ? MENTION_RESOURCE_TYPES[kind as MentionKind]
    : null
  return type ? workspaceResourcePath({ workspaceId, type, id }) : null
}
