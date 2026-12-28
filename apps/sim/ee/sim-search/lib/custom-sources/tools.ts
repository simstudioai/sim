import { db } from '@sim/db'
import {
  credential,
  credentialGroupEnrollment,
  type ManagedMcpToolSnapshot,
  organizationMcpSource,
  organizationMcpTool,
} from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { compareStrings } from '@sim/utils/string'
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm'
import { ASSISTANT_TOOL_DESCRIPTION_MAX_CHARS } from '@/lib/assistant-actions/limits'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { loadSortedCustomMcpTools } from '@/lib/custom-mcp/account'
import { customMcpDefinitionHash, needsNewDecision } from '@/lib/custom-mcp/tool-policy'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

/** Accounts whose saved tool lists are merged, because a server may list different tools to each. */
const LISTED_ACCOUNTS = 20

/** Adds a tool or changes its mark, or turns it off when `effect` is null. */
export type CustomSourceToolDecision =
  | {
      name: string
      effect: 'read' | 'write'
      /** The tool as the admin saw it. */
      version: string
    }
  | { name: string; effect: null }

/** Covers everything a read or write decision rests on, including what the server says about it. */
function toolVersion(tool: ManagedMcpToolSnapshot) {
  return sha256Hex(
    JSON.stringify([tool.name, customMcpDefinitionHash(tool), tool.declaredReadOnly ?? null])
  )
}

/** The tools the source listed when people last connected, the admin's own list first. */
async function loadListedTools(serverId: string, userId: string, executor: DbOrTx) {
  const accounts = await executor
    .select({ tools: credential.mcpTools })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .where(
      and(
        eq(credential.mcpServerId, serverId),
        eq(credential.managedOauthStatus, 'active'),
        isNotNull(credential.mcpTools)
      )
    )
    .orderBy(
      desc(sql`${credentialGroupEnrollment.userId} = ${userId}`),
      sql`${credential.mcpToolsRefreshedAt} DESC NULLS LAST`
    )
    .limit(LISTED_ACCOUNTS)
  const tools = new Map<string, ManagedMcpToolSnapshot>()
  for (const account of accounts)
    for (const tool of account.tools ?? [])
      if (tool.name.length > 0 && tool.name.length <= 128 && !tools.has(tool.name))
        tools.set(tool.name, tool)
  return tools
}

/** The tools the person's own account listed last, or null while it is not connected. */
export async function loadOwnListedTools(
  serverId: string,
  userId: string,
  executor: DbOrTx = db
): Promise<ReadonlyMap<string, ManagedMcpToolSnapshot> | null> {
  const [account] = await executor
    .select({ tools: credential.mcpTools })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .where(
      and(
        eq(credential.mcpServerId, serverId),
        eq(credentialGroupEnrollment.userId, userId),
        eq(credential.managedOauthStatus, 'active'),
        isNotNull(credential.mcpTools)
      )
    )
    .limit(1)
  return account ? new Map(account.tools?.map((tool) => [tool.name, tool])) : null
}

/** A tool whose `effect` is null is off until an admin adds it. */
export async function listCustomSourceTools(
  source: { id: string; serverId: string },
  userId: string
) {
  const [listed, sorted] = await Promise.all([
    loadListedTools(source.serverId, userId, db),
    loadSortedCustomMcpTools(source.id),
  ])
  const current = [...listed.values()].map((tool) => {
    const decision = sorted.get(tool.name)
    return {
      name: tool.name,
      description: (tool.description ?? '').slice(0, ASSISTANT_TOOL_DESCRIPTION_MAX_CHARS),
      version: toolVersion(tool),
      suggestedEffect: tool.declaredReadOnly === true ? ('read' as const) : ('write' as const),
      effect: decision && !needsNewDecision(decision, tool) ? decision.effect : null,
    }
  })
  /** Still in use for anyone whose account has them, so an admin can always turn them off. */
  const unlisted = [...sorted.values()]
    .filter((tool) => !listed.has(tool.name))
    .map(({ name, effect }) => ({
      name,
      description: '',
      version: null,
      suggestedEffect: effect,
      effect,
    }))
  return [...current, ...unlisted].sort((left, right) => compareStrings(left.name, right.name))
}

/** Saves the decisions under the source's row lock. Returns how many tools changed. */
export async function saveCustomSourceTools(
  tx: DbTransaction,
  source: { id: string; serverId: string; lastToolRevision: number },
  userId: string,
  decisions: readonly CustomSourceToolDecision[]
): Promise<number> {
  if (new Set(decisions.map((entry) => entry.name)).size !== decisions.length)
    throw new OrchestrationError('validation', 'A tool is listed twice')
  const [listed, sorted] = await Promise.all([
    loadListedTools(source.serverId, userId, tx),
    loadSortedCustomMcpTools(source.id, tx),
  ])
  let revision = source.lastToolRevision
  let changed = 0
  const now = new Date()
  for (const next of decisions) {
    const saved = sorted.get(next.name)
    if (next.effect === null) {
      if (!saved) continue
      await tx
        .delete(organizationMcpTool)
        .where(
          and(eq(organizationMcpTool.sourceId, source.id), eq(organizationMcpTool.name, next.name))
        )
      changed += 1
      continue
    }
    const tool = listed.get(next.name)
    if (!tool || toolVersion(tool) !== next.version)
      throw new OrchestrationError(
        'conflict',
        `The ${next.name} tool changed. Load the source again and review the tool.`
      )
    /** A new revision returns people's saved settings to Ask, so an unchanged decision keeps its own. */
    if (saved?.effect === next.effect && !needsNewDecision(saved, tool)) continue
    revision += 1
    const values = {
      effect: next.effect,
      declaredReadOnly: tool.declaredReadOnly ?? null,
      revision,
      updatedAt: now,
    }
    await tx
      .insert(organizationMcpTool)
      .values({ sourceId: source.id, name: next.name, ...values })
      .onConflictDoUpdate({
        target: [organizationMcpTool.sourceId, organizationMcpTool.name],
        set: values,
      })
    changed += 1
  }
  if (changed > 0)
    await tx
      .update(organizationMcpSource)
      .set({ lastToolRevision: revision, updatedAt: now })
      .where(eq(organizationMcpSource.id, source.id))
  return changed
}
