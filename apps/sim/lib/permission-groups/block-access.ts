import { type AccessItem, normalizeAccessIntegrationId } from '@/lib/permission-groups/access-items'
import { resolveAccessControlBlockType } from '@/lib/permission-groups/integration-allowlist'
import { getBlockDisplay } from '@/blocks/display'

/**
 * The universal workflow entry point. Every retired entry point resolves to it,
 * and it is never an allowlist row, so both it and anything that resolves to it
 * are exempt.
 */
const UNIVERSAL_ENTRY_POINT = 'start_trigger'

/**
 * Block types that bypass permission-group access control entirely.
 *
 * Three kinds are exempt:
 *  - `start_trigger`: the universal workflow entry point. A workflow must be
 *    startable whatever the integration allowlist says.
 *  - A retired entry point — `starter`, `manual_trigger`, `api_trigger`,
 *    `chat_trigger` — whose successor is `start_trigger`. It is judged as the
 *    universal entry point, and the universal entry point is exempt, so it must
 *    be too. The editor never offers `start_trigger` as an allowlist row, so
 *    without this every active allowlist refuses every workflow still carrying
 *    an old starter block.
 *  - A hidden utility block with no successor that is not an integration
 *    (`thinking`, `vision`, `credential_group`). No admin row governs it.
 *
 * A hidden *integration* is deliberately not exempt, retired or not: Instagram
 * and Spotify are hidden from the toolbar but still reach their services, so
 * they are editor rows an admin can deny like any other integration.
 *
 * A *superseded* block is deliberately not exempt either. Legacy `slack` talks
 * to Slack exactly as `slack_v2` does, so exempting it let an allowlist naming
 * `slack_v2` be satisfied by `slack` — reachable through workflow import, the
 * API, or a Copilot-built workflow, and invisible to the admin who configured
 * the allowlist. It is judged as its successor instead; see
 * {@link resolveAccessControlBlockType}.
 *
 * Shared by the runtime enforcement paths and the Access Control editor, so the
 * set that is hidden and the set that is skipped cannot drift apart.
 */
export function isBlockTypeAccessControlExempt(blockType: string): boolean {
  if (blockType === UNIVERSAL_ENTRY_POINT) return true
  const block = getBlockDisplay(blockType)
  if (block?.hideFromToolbar !== true) return false
  const successor = resolveAccessControlBlockType(blockType)
  if (successor === UNIVERSAL_ENTRY_POINT) return true
  return successor === blockType && block.category !== 'tools'
}

/**
 * Whether `blockType` is a row in the Access Control editor's allowlist
 * universe — the set the editor materializes an allowlist from and compares
 * against to collapse one back to `null`.
 *
 * Narrower than {@link isBlockTypeAccessControlExempt} on purpose. A superseded
 * block must stay non-exempt at runtime (legacy `slack` reaches Slack and is
 * judged as `slack_v2`), but it must not be an editor row: the editor renders
 * only visible blocks, so an admin narrowing a previously-unrestricted
 * allowlist by unchecking `slack_v2` would still write the hidden `slack` into
 * it — and canonical resolution then reads that entry as `slack_v2` and allows
 * the very integration the admin just denied.
 *
 * Viewer-independent, like the exemption: it reads the pure block lookup and the
 * generated successor map, never the visibility projection, so a preview block
 * gated for the acting admin stays in the universe and keeps its stored grant.
 */
export function isAccessControlAllowlistRow(blockType: string): boolean {
  if (isBlockTypeAccessControlExempt(blockType)) return false
  return resolveAccessControlBlockType(blockType) === blockType
}

/**
 * Whether an item exists for runs with no person behind them: a trigger block, such as Schedule,
 * or the public API. No such run counts anybody's own grants, so only a workspace grant gives it.
 */
export function isForAutomatedRunsOnly(item: AccessItem): boolean {
  if (item.kind === 'feature') return item.configKey === 'disablePublicApi'
  return (
    item.kind === 'integration' &&
    getBlockDisplay(normalizeAccessIntegrationId(item.id))?.category === 'triggers'
  )
}
