import {
  peopleDirectoryChange as change,
  peopleDirectoryEntry as entry,
  peopleDirectoryStage as stage,
  peopleDirectorySync as sync,
} from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import { MAX_CHAIN_DEPTH } from '@/lib/people/hierarchy'
import type { StageRun } from '@/lib/people/sync/stage'

/**
 * How long the directory keeps a change, then forgets it, departures included. A return holds its
 * departure's details for as long as its own row is kept.
 */
export const DIRECTORY_CHANGE_RETENTION_DAYS = 90

/** The published fields a change compares: each one's name in a change, and its entry column. */
const COMPARED_FIELDS = [
  ['name', entry.name],
  ['email', entry.email],
  ['title', entry.title],
  ['department', entry.department],
  ['location', entry.location],
  ['startDate', entry.startDate],
  ['timezone', entry.timezone],
  ['costCenter', entry.costCenter],
  ['division', entry.division],
  ['employeeType', entry.employeeType],
] as const

/** A field a change can name. A manager is compared by who they are, and named by their name. */
export type DirectoryChangeField = (typeof COMPARED_FIELDS)[number][0] | 'manager'

/**
 * A person's published details as a change records them, with their manager's name and person
 * key at that time.
 */
export type DirectorySnapshot = Partial<Record<DirectoryChangeField | 'managerKey', string | null>>

/** The entry columns publication writes from the stage, other than the manager reference. */
export const PUBLISHED_COLUMNS = COMPARED_FIELDS.map(([, column]) => column.name)

/** `columns`, each qualified by `alias`, as a comma-separated SQL list. */
export function qualifiedColumns(alias: string, columns: readonly string[]): SQL {
  return sql.raw(columns.map((column) => `${alias}.${column}`).join(', '))
}

/** The key change history knows a person by: the source's key for them, else their external ID. */
export function personKey(alias: string): SQL {
  return sql.raw(`coalesce(${alias}.source_key, ${alias}.external_id)`)
}

/**
 * A row's {@link DirectorySnapshot}, given its manager's row (`manager`, for the name) and the
 * row holding their key after this publish (`managerKey`, a `key` column).
 */
function snapshot(row: string, manager: string, managerKey: string): SQL {
  const fields = COMPARED_FIELDS.map(([name, column]) => `'${name}', ${row}.${column.name}`)
  return sql.raw(`jsonb_build_object(${fields.join(', ')}, 'manager', ${manager}.name,
    'managerKey', coalesce(${managerKey}.key, ${row}.manager))`)
}

/** The fields two {@link DirectorySnapshot} expressions disagree on, as a `text[]`. */
export function changedFields(before: string, after: string): SQL {
  const differs = [...COMPARED_FIELDS.map(([name]) => [name, name]), ['manager', 'managerKey']]
    .map(
      ([name, key]) =>
        `CASE WHEN ${before}->'${key}' IS DISTINCT FROM ${after}->'${key}' THEN '${name}' END`
    )
    .join(', ')
  return sql.raw(`array_remove(ARRAY[${differs}]::text[], NULL)`)
}

/**
 * Moves saved history to the key each person has after this publish, where they are the person or
 * anyone's manager. A SCIM provider may edit an `externalId` in place, or first send one, for a
 * user resource it keeps: left under the old key, that person's earlier changes would name no one,
 * and as a manager they would lose sight of their own reports' departures. All keys move in one
 * statement, so two people whose IDs were swapped each keep their own history.
 */
async function moveHistoryToNewKeys(tx: DbTransaction, { organizationId, runId }: StageRun) {
  const managerMoved = (side: 'before' | 'after') =>
    sql.raw(`CASE WHEN m.keys ? (c.${side}->>'managerKey')
      THEN jsonb_set(c.${side}, '{managerKey}', m.keys->(c.${side}->>'managerKey')) ELSE c.${side} END`)
  const managersMoved = (column: 'managers' | 'departed_managers') =>
    sql.raw(`ARRAY(SELECT coalesce(m.keys->>k.key, k.key)
      FROM unnest(c.${column}) WITH ORDINALITY k(key, position) ORDER BY k.position)`)
  await tx.execute(sql`
    WITH moved AS MATERIALIZED (
      SELECT jsonb_object_agg(${personKey('e')}, ${personKey('s')}) AS keys
      FROM ${entry} e JOIN ${stage} s ON s.external_id = e.external_id
      WHERE e.organization_id = ${organizationId} AND s.organization_id = ${organizationId}
        AND s.run_id = ${runId} AND e.source_key IS DISTINCT FROM s.source_key
    )
    UPDATE ${change} c SET person_key = coalesce(m.keys->>c.person_key, c.person_key),
      managers = ${managersMoved('managers')},
      departed_managers = CASE WHEN c.departed_managers IS NOT NULL THEN ${managersMoved('departed_managers')} END,
      before = ${managerMoved('before')}, after = ${managerMoved('after')}
    FROM moved m
    WHERE m.keys IS NOT NULL AND c.organization_id = ${organizationId}
      AND (m.keys ? c.person_key OR m.keys ?| c.managers OR m.keys ?| c.departed_managers
        OR m.keys ? (c.before->>'managerKey') OR m.keys ? (c.after->>'managerKey'))
  `)
}

/**
 * Records what this publish changes, in the publish's transaction and before it writes the
 * entries: everyone staged but not published joins, everyone published but not staged leaves, and
 * anyone whose published fields differ changes. It compares the final staged values, after
 * restored fields and resolved manager references, so it records exactly what publication writes.
 *
 * A staged and a published account are the same person when their external IDs match, or, when
 * the source deleted and recreated them under a new external ID, when their source keys do. Every
 * published person, and so every manager, is named by the key they have after this publish, so
 * neither a recreated manager nor the first publish to know a person's source key changes anyone's
 * manager. Nothing is recorded until the sync has published once: its first publish, which may
 * follow a disconnect, the only way to connect a different source or tenant, is the baseline. A
 * publish that empties the directory and the one that restores it are both recorded, and a publish
 * that changes nothing writes nothing. A join of someone whose departure is still kept records
 * it. Changes carry the time they are written, which is nearer the publish's commit than the start
 * of its transaction.
 */
export async function recordDirectoryChanges(
  tx: DbTransaction,
  run: StageRun,
  source: typeof sync.$inferSelect.source
): Promise<void> {
  const { organizationId, runId } = run
  const [state] = await tx.execute<{ published: boolean; nestloop: string; jit: string }>(sql`
    SELECT last_success_at IS NOT NULL AS published, current_setting('enable_nestloop') AS nestloop,
      current_setting('jit') AS jit
    FROM ${sync} WHERE organization_id = ${organizationId}`)
  if (!state?.published) return
  const columns = (alias: string) => qualifiedColumns(alias, PUBLISHED_COLUMNS)
  // The stage is refilled every run, so its statistics rarely describe it, and a nested loop
  // planned for a few rows would compare every pair of 12,000 people: every join below is on
  // equality, so hash and merge joins keep the diff linear whatever the estimates. With estimates
  // that do describe it, the diff costs enough to be JIT compiled, which takes far longer than
  // running it.
  await tx.execute(
    sql`SELECT set_config('enable_nestloop', 'off', true), set_config('jit', 'off', true)`
  )
  // Only a SCIM person's key can change under one external ID: the other sources' key is that ID.
  if (source === 'scim') await moveHistoryToNewKeys(tx, run)
  const chained = await tx.execute<{ id: string; live: string | null; staged: string | null }>(sql`
    WITH live AS MATERIALIZED (
      SELECT e.external_id AS id, e.source_key, ${personKey('e')} AS key,
        e.manager_external_id AS manager, ${columns('e')}
      FROM ${entry} e WHERE e.organization_id = ${organizationId}
    ), staged AS MATERIALIZED (
      SELECT s.external_id AS id, s.source_key, ${personKey('s')} AS key,
        s.manager_external_id AS manager, ${columns('s')}
      FROM ${stage} s WHERE s.organization_id = ${organizationId} AND s.run_id = ${runId}
    ), by_id AS (
      SELECT l.id AS live_id, s.id AS staged_id, coalesce(l.source_key, s.source_key) AS source_key
      FROM live l FULL JOIN staged s ON s.id = l.id
    ), recreated AS (
      SELECT max(live_id) AS live_id, max(staged_id) AS staged_id FROM by_id
      WHERE (live_id IS NULL) <> (staged_id IS NULL) AND source_key IS NOT NULL
      GROUP BY source_key HAVING count(live_id) = 1 AND count(staged_id) = 1
    ), people AS MATERIALIZED (
      SELECT l.id AS live_id, s.id AS staged_id, coalesce(s.key, l.key) AS key
      FROM live l FULL JOIN (
        SELECT s.id, s.key, coalesce(r.live_id, s.id) AS live_id
        FROM staged s LEFT JOIN recreated r ON r.staged_id = s.id
      ) s ON s.live_id = l.id
    ), changes AS MATERIALIZED (
      SELECT gen_random_uuid()::text AS id, p.live_id, p.staged_id, p.key,
        CASE WHEN s.id IS NULL THEN 'left' WHEN l.id IS NULL THEN 'joined' ELSE 'changed' END AS kind,
        CASE WHEN l.id IS NOT NULL THEN ${snapshot('l', 'lm', 'lk')} END AS before,
        CASE WHEN s.id IS NOT NULL THEN ${snapshot('s', 'sm', 'sm')} END AS after
      FROM people p
      LEFT JOIN live l ON l.id = p.live_id
      LEFT JOIN live lm ON lm.id = l.manager LEFT JOIN people lk ON lk.live_id = l.manager
      LEFT JOIN staged s ON s.id = p.staged_id LEFT JOIN staged sm ON sm.id = s.manager
      WHERE l.id IS NULL OR s.id IS NULL
        OR (${columns('l')}, coalesce(lk.key, l.manager))
          IS DISTINCT FROM (${columns('s')}, coalesce(sm.key, s.manager))
    ), written AS (
      INSERT INTO ${change} (id, organization_id, person_key, kind, before, after, managers, published_at)
      SELECT c.id, ${organizationId}, c.key, c.kind, c.before, c.after, '{}', (SELECT clock_timestamp())
      FROM changes c
    )
    SELECT c.id, c.live_id AS live, c.staged_id AS staged FROM changes c
    WHERE c.kind <> 'changed' OR c.before->'managerKey' IS DISTINCT FROM c.after->'managerKey'
  `)
  const joined = chained.filter((change) => !change.live).map((change) => change.id)
  if (joined.length) await recordReturns(tx, run, joined)
  await tx.execute(
    sql`SELECT set_config('enable_nestloop', ${state.nestloop}, true), set_config('jit', ${state.jit}, true)`
  )
  if (chained.length) await recordManagerChains(tx, run, chained)
}

/**
 * Stores on each join in `joined` the person's last departure within the retention window, even
 * when the purge lags: their details then, and who they reported to, who alone may see the join as
 * a return.
 */
async function recordReturns(
  tx: DbTransaction,
  { organizationId }: StageRun,
  joined: readonly string[]
) {
  await tx.execute(sql`
    WITH departure AS MATERIALIZED (
      SELECT DISTINCT ON (person_key) person_key, before, managers FROM ${change}
      WHERE organization_id = ${organizationId} AND kind = 'left'
        AND published_at >= now() - make_interval(days => ${DIRECTORY_CHANGE_RETENTION_DAYS})
      ORDER BY person_key, published_at DESC
    )
    UPDATE ${change} c SET before = d.before, departed_managers = d.managers
    FROM jsonb_array_elements_text(${JSON.stringify(joined)}::text::jsonb) AS j(id), departure d
    WHERE c.organization_id = ${organizationId} AND c.id = j.id AND d.person_key = c.person_key
  `)
}

/** Each person's manager and key, by external ID. */
type ReportingLines = Map<string, { manager: string | null; key: string }>

/**
 * The keys of everyone above `id` in `lines`, nearest first, as far as the chart walks, each named
 * by the key they have after this publish, which `staged` holds.
 */
function managerChain(lines: ReportingLines, id: string, staged: ReportingLines) {
  const keys: string[] = []
  const visited = new Set([id])
  for (let next = lines.get(id)?.manager; next && !visited.has(next); ) {
    const line = lines.get(next)
    if (!line || keys.length >= MAX_CHAIN_DEPTH) break
    visited.add(next)
    keys.push(staged.get(next)?.key ?? line.key)
    next = line.manager
  }
  return keys
}

/**
 * Stores who each departure, join and manager change's person reported to, at any level, before
 * and after it, each once: the scope of an org's changes and who may see a departure. Any other
 * change keeps none, and an org's scope reads it from the chart as it is now. The reporting lines
 * are read once and walked in memory, so a reorg costs two reads and one write, not a query per
 * manager.
 */
async function recordManagerChains(
  tx: DbTransaction,
  { organizationId, runId }: StageRun,
  chained: readonly { id: string; live: string | null; staged: string | null }[]
) {
  const lines = async (rows: SQL) => {
    const read = await tx.execute<{ id: string; manager: string | null; key: string }>(rows)
    return new Map(read.map(({ id, ...line }) => [id, line])) satisfies ReportingLines
  }
  const live = await lines(sql`
    SELECT e.external_id AS id, e.manager_external_id AS manager, ${personKey('e')} AS key
    FROM ${entry} e WHERE e.organization_id = ${organizationId}`)
  const staged = await lines(sql`
    SELECT s.external_id AS id, s.manager_external_id AS manager, ${personKey('s')} AS key
    FROM ${stage} s WHERE s.organization_id = ${organizationId} AND s.run_id = ${runId}`)
  const managers = chained
    .map(({ id, live: liveId, staged: stagedId }) => ({
      id,
      managers: [
        ...new Set([
          ...(liveId ? managerChain(live, liveId, staged) : []),
          ...(stagedId ? managerChain(staged, stagedId, staged) : []),
        ]),
      ],
    }))
    .filter((chain) => chain.managers.length)
  if (!managers.length) return
  await tx.execute(sql`
    UPDATE ${change} c SET managers = ARRAY(SELECT jsonb_array_elements_text(m.managers))
    FROM jsonb_to_recordset(${JSON.stringify(managers)}::text::jsonb) AS m(id text, managers jsonb)
    WHERE c.organization_id = ${organizationId} AND c.id = m.id
  `)
}
