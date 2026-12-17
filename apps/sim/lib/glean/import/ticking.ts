import { db } from '@sim/db'
import { type SourceImportChoiceMode, sourceImportChoice, sourceImportItem } from '@sim/db/schema'
import { and, eq, inArray, ne, or, type SQL, sql } from 'drizzle-orm'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { type GleanImportActor, notesWith } from '@/lib/glean/import/conditions'
import {
  defaultGleanImportMode,
  GLEAN_CHOSEN,
  GLEAN_IMPORT_SHARED_SECTIONS,
  type GleanImportSection,
  gleanImportSectionOf,
  isSharedSection,
} from '@/lib/glean/import/ledger'
import type { GleanItemKind, GleanItemRef } from '@/lib/glean/types'

/**
 * Which items are ticked without being named. Something another person owns never is, unless it is
 * a document or an agent under "Shared with you": the rule is here once for items being found and once for
 * those already recorded. In the organization's import whose something is makes no difference.
 */

/** Whether a section's mode ticks its items. */
export function ticks(mode: SourceImportChoiceMode): boolean {
  return mode === 'all_except_excluded'
}

/** How each section's items start, as the person chose or by default. */
export async function readModes(
  executor: DbOrTx,
  importId: string
): Promise<(section: GleanImportSection) => SourceImportChoiceMode> {
  const rows = await executor
    .select({ section: sourceImportChoice.section, mode: sourceImportChoice.mode })
    .from(sourceImportChoice)
    .where(eq(sourceImportChoice.importId, importId))
  const chosen = new Map(rows.map((row) => [row.section, row.mode]))
  return (section) => chosen.get(section) ?? defaultGleanImportMode(section)
}

export function startsTicked(
  ref: Pick<GleanItemRef, 'kind' | 'ownedByCaller' | 'startsUnticked'>,
  modeOf: (section: GleanImportSection) => SourceImportChoiceMode,
  scope: GleanImportActor['scope']
): boolean {
  const section = gleanImportSectionOf(ref.kind, ref.ownedByCaller)
  const named = scope === 'organization' || ref.ownedByCaller || isSharedSection(section)
  return named && !ref.startsUnticked && ticks(modeOf(section))
}

/**
 * An agent listed as someone else's until it could be told that the person made it. It is then
 * theirs like any new one, so it starts the way those do. Not once the person chose for it: they
 * ticked or unticked it by itself, or an import got to it, which takes a tick of theirs.
 */
export const isNewlyOwn = sql`(${sourceImportItem.section} = ${gleanImportSectionOf('agent', false)}
  AND excluded.section = ${gleanImportSectionOf('agent', true)}
  AND ${sourceImportItem.status} = 'found' AND ${sourceImportItem.handledVersionKey} IS NULL
  AND NOT ${sourceImportItem.notes} ? ${GLEAN_CHOSEN})`

/** The recorded items that ticking their whole section may tick. */
export function tickedWithSection(scope: GleanImportActor['scope']): SQL | undefined {
  if (scope === 'organization') return sql`true`
  return or(
    eq(sourceImportItem.ownedByCaller, true),
    inArray(sourceImportItem.section, [...GLEAN_IMPORT_SHARED_SECTIONS])
  )
}

/** Glean's IDs of the items of a kind that are ticked, which is what keeps them up to date. */
export async function readTickedIds(
  importId: string,
  kind: GleanItemKind
): Promise<ReadonlySet<string>> {
  const rows = await db
    .select({ externalId: sourceImportItem.externalId })
    .from(sourceImportItem)
    .where(
      and(
        eq(sourceImportItem.importId, importId),
        eq(sourceImportItem.kind, kind),
        eq(sourceImportItem.selected, true)
      )
    )
  return new Set(rows.map(({ externalId }) => externalId))
}

/** An item of an import, ticked or not. */
export interface GleanItemTick {
  id: string
  selected: boolean
}

/** Ticks single items, and answers the sections that had one unticked. The import is locked. */
export async function tickItems(
  tx: DbTransaction,
  importId: string,
  items: readonly GleanItemTick[],
  now: Date
): Promise<Set<string>> {
  const unticked = new Set<string>()
  for (const selected of [true, false]) {
    const ids = items.filter((item) => item.selected === selected).map(({ id }) => id)
    if (ids.length === 0) continue
    const changed = await tx
      .update(sourceImportItem)
      .set({ selected, notes: notesWith(GLEAN_CHOSEN), updatedAt: now })
      .where(
        and(
          eq(sourceImportItem.importId, importId),
          inArray(sourceImportItem.id, ids),
          ne(sourceImportItem.selected, selected)
        )
      )
      .returning({ section: sourceImportItem.section })
    if (!selected) for (const { section } of changed) unticked.add(section)
  }
  return unticked
}
