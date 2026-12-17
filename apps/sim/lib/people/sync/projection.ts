import {
  peopleDirectoryEntry as entry,
  peopleDirectoryIssue as issue,
  peopleDirectoryStage as stage,
  peopleDirectorySync as sync,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { findReportingLoopMembers } from '@/lib/people/hierarchy'
import type { StageRun } from '@/lib/people/sync/stage'

const logger = createLogger('PeopleDirectoryPublish')

/** An issue as each publish step returns it, before whether the chart kept the account is known. */
type IssueDetails = Pick<
  typeof issue.$inferInsert,
  | 'externalId'
  | 'kind'
  | 'email'
  | 'login'
  | 'name'
  | 'title'
  | 'fields'
  | 'resolution'
  | 'reference'
>

type IssueRow = IssueDetails & { keptPrevious: boolean }

/**
 * Publishes one finished generation atomically. Existing external identities retain their public
 * People IDs. An account the source returned unusable is skipped, or keeps its last published
 * version when it is already in the chart; a shared email is settled by the account whose login is
 * that email, or held for review; a manager reference is matched to one account by ID, employee
 * number, email or login, tried in that order; reporting loops lose their links. The organization's issue list
 * is replaced with what this publish skipped, kept or changed.
 */
export async function publishStagedSnapshot(
  tx: DbTransaction,
  run: StageRun,
  source: typeof sync.$inferSelect.source
) {
  const [current] = await tx
    .select({ id: sync.organizationId })
    .from(sync)
    .where(
      and(
        eq(sync.organizationId, run.organizationId),
        eq(sync.runId, run.runId),
        eq(sync.phase, 'publish'),
        eq(sync.source, source)
      )
    )
    .for('update')
  if (!current)
    throw new OrchestrationError(
      'conflict',
      'This directory generation is no longer ready to publish.'
    )
  if (source === 'entra') {
    const [unfinished] = await tx
      .select({ id: stage.externalId })
      .from(stage)
      .where(
        and(
          eq(stage.organizationId, run.organizationId),
          eq(stage.runId, run.runId),
          eq(stage.reportsComplete, false)
        )
      )
      .limit(1)
    if (unfinished)
      throw new OrchestrationError('conflict', 'Some directory relationships are still pending.')
  }
  /** This run's stage rows, optionally through a table alias. */
  const inRun = (alias?: 's' | 'fresh' | 'other') => {
    const column = (name: string) => sql.raw(alias ? `${alias}.${name}` : name)
    return sql`${column('organization_id')} = ${run.organizationId} AND ${column('run_id')} = ${run.runId}`
  }
  const issues: IssueRow[] = []
  const record = (rows: readonly IssueDetails[], kept?: ReadonlySet<string>) => {
    for (const row of rows)
      issues.push({ ...row, keptPrevious: kept?.has(row.externalId) ?? false })
  }

  // Shared emails: the one account whose login is the email keeps it and the others drop out;
  // with no such account, or several, every account in the group waits for review.
  const shared = await tx.execute<IssueDetails>(sql`
    WITH readable AS (
      SELECT external_id, email, coalesce(lower(login) = email, false) AS login_matches FROM ${stage}
      WHERE ${inRun()} AND email IS NOT NULL AND issue IS DISTINCT FROM 'invalid_email'
    ), groups AS (
      SELECT email, count(*) FILTER (WHERE login_matches) = 1 AS settled FROM readable
      GROUP BY email HAVING count(*) > 1
    ), members AS (
      SELECT r.external_id, g.settled, g.settled AND r.login_matches AS chosen
      FROM readable r JOIN groups g USING (email)
    ), dropped AS (
      DELETE FROM ${stage} s USING members m
      WHERE ${inRun('s')} AND s.external_id = m.external_id AND m.settled AND NOT m.chosen
      RETURNING s.external_id, s.email, s.login, s.name, s.title
    ), held AS (
      UPDATE ${stage} s SET issue = 'duplicate_email', issue_fields = NULL FROM members m
      WHERE ${inRun('s')} AND s.external_id = m.external_id AND NOT m.settled
      RETURNING s.external_id, s.email, s.login, s.name, s.title
    )
    SELECT external_id AS "externalId", 'duplicate_email' AS kind, email, login, name, title,
      NULL::text[] AS fields, 'auto' AS resolution FROM dropped
    UNION ALL
    SELECT external_id, 'duplicate_email', email, login, name, title, NULL::text[], 'needs_review' FROM held
  `)

  // An unpublishable account already in the chart keeps its last published version, unless a
  // freshly read account now has its email, so chart emails stay unique. Entries an earlier release
  // published with one email keep only the longest-standing of them.
  const unreadable = await tx.execute<IssueDetails>(sql`
    SELECT external_id AS "externalId", 'invalid_email' AS kind, email, login, name, title,
      NULL::text[] AS fields, NULL AS resolution
    FROM ${stage} WHERE ${inRun()} AND issue = 'invalid_email'
  `)
  const kept = await tx.execute<{ externalId: string }>(sql`
    UPDATE ${stage} s SET email = e.email, name = e.name, title = e.title, department = e.department,
      location = e.location, start_date = e.start_date, timezone = e.timezone,
      cost_center = e.cost_center, division = e.division, employee_type = e.employee_type,
      manager_external_id = e.manager_external_id, issue = NULL, issue_fields = NULL
    FROM ${entry} e
    WHERE ${inRun('s')} AND s.issue IN ('invalid_email', 'duplicate_email')
      AND e.organization_id = s.organization_id AND e.external_id = s.external_id
      AND NOT EXISTS (
        SELECT 1 FROM ${stage} fresh
        WHERE ${inRun('fresh')} AND fresh.email = e.email
          AND (fresh.issue IS NULL OR fresh.issue = 'field_cleared')
      )
      AND NOT EXISTS (
        SELECT 1 FROM ${stage} other JOIN ${entry} oe
          ON oe.organization_id = other.organization_id AND oe.external_id = other.external_id
        WHERE ${inRun('other')} AND other.issue IN ('invalid_email', 'duplicate_email')
          AND oe.email = e.email AND (oe.created_at, oe.id) < (e.created_at, e.id)
      )
    RETURNING s.external_id AS "externalId"
  `)
  const keptIds = new Set(kept.map((row) => row.externalId))
  record(shared, keptIds)
  record(unreadable, keptIds)
  // A field the source gave unreadably keeps its value from the chart for an account already in it.
  const restored = await tx.execute<{ externalId: string }>(sql`
    UPDATE ${stage} s SET
      title = CASE WHEN 'title' = ANY(s.issue_fields) THEN e.title ELSE s.title END,
      department = CASE WHEN 'department' = ANY(s.issue_fields) THEN e.department ELSE s.department END,
      location = CASE WHEN 'location' = ANY(s.issue_fields) THEN e.location ELSE s.location END,
      manager_external_id = CASE WHEN 'manager' = ANY(s.issue_fields)
        THEN e.manager_external_id ELSE s.manager_external_id END
    FROM ${entry} e
    WHERE ${inRun('s')} AND s.issue = 'field_cleared'
      AND e.organization_id = s.organization_id AND e.external_id = s.external_id
    RETURNING s.external_id AS "externalId"
  `)
  const restoredIds = new Set(restored.map((row) => row.externalId))
  await tx.execute(
    sql`DELETE FROM ${stage} WHERE ${inRun()} AND issue IN ('invalid_email', 'duplicate_email')`
  )

  // A manager reference names one account: by its exact ID, else its employee number, email or
  // login in any case, tried in that order. Every source stages references trimmed. A reference
  // several accounts share at the first step that matches is left unlinked with a warning; one that
  // names nobody, such as a departed manager, is left unlinked and counted.
  //
  // Table statistics describe an earlier run, so the planner expects about one row here and would
  // compare every reference with every account in nested loops.
  await tx.execute(sql`SET LOCAL enable_nestloop = off`)
  const [managers] = await tx.execute<{
    ambiguous: IssueDetails[]
    references: number
    byId: number
    byEmployeeNumber: number
    byEmail: number
    byLogin: number
    unmatched: number
  }>(sql`
    WITH refs AS (
      SELECT s.ctid AS child, s.manager_external_id AS reference,
        other.external_id IS NOT NULL AS direct, lower(s.manager_external_id) AS folded
      FROM ${stage} s LEFT JOIN ${stage} other
        ON ${inRun('other')} AND other.external_id = s.manager_external_id
      WHERE ${inRun('s')} AND s.manager_external_id IS NOT NULL
    ), unlinked AS (
      SELECT * FROM refs WHERE NOT direct
    ), matched AS (
      SELECT u.child, 1 AS step, other.external_id AS id FROM unlinked u
        JOIN ${stage} other ON ${inRun('other')} AND lower(other.employee_number) = u.folded
      UNION ALL
      SELECT u.child, 2, other.external_id FROM unlinked u
        JOIN ${stage} other ON ${inRun('other')} AND lower(other.email) = u.folded
      UNION ALL
      SELECT u.child, 3, other.external_id FROM unlinked u
        JOIN ${stage} other ON ${inRun('other')} AND lower(other.login) = u.folded
    ), decided AS (
      SELECT DISTINCT ON (child) child, step, count(DISTINCT id) AS matches, min(id) AS id
      FROM matched GROUP BY child, step ORDER BY child, step
    ), resolved AS (
      SELECT r.child, r.reference, r.direct, d.step, coalesce(d.matches, 0) AS matches,
        CASE WHEN d.matches = 1 THEN d.id END AS manager
      FROM refs r LEFT JOIN decided d USING (child)
    ), updated AS (
      UPDATE ${stage} s SET manager_external_id = r.manager FROM resolved r
      WHERE ${inRun('s')} AND s.ctid = r.child AND NOT r.direct
      RETURNING s.external_id, s.email, s.login, s.name, s.title, r.reference, r.matches
    )
    SELECT
      coalesce((
        SELECT jsonb_agg(jsonb_build_object('externalId', external_id, 'kind', 'manager_ambiguous',
          'email', email, 'login', login, 'name', name, 'title', title, 'fields', NULL,
          'resolution', NULL, 'reference', reference) ORDER BY external_id)
        FROM updated WHERE matches > 1
      ), '[]'::jsonb) AS ambiguous,
      count(*)::int AS "references",
      count(*) FILTER (WHERE direct)::int AS "byId",
      count(*) FILTER (WHERE step = 1 AND matches = 1)::int AS "byEmployeeNumber",
      count(*) FILTER (WHERE step = 2 AND matches = 1)::int AS "byEmail",
      count(*) FILTER (WHERE step = 3 AND matches = 1)::int AS "byLogin",
      count(DISTINCT reference) FILTER (WHERE NOT direct AND matches = 0)::int AS unmatched
    FROM resolved
  `)
  await tx.execute(sql`SET LOCAL enable_nestloop TO DEFAULT`)
  const { ambiguous, ...managerCounts } = managers
  record(ambiguous)
  await tx
    .update(sync)
    .set({ unmatchedManagers: managerCounts.unmatched })
    .where(eq(sync.organizationId, run.organizationId))
  logger.info('Matched directory manager references', {
    organizationId: run.organizationId,
    ...managerCounts,
    ambiguous: ambiguous.length,
  })

  // Someone named as their own manager heads their chart, as Okta models its CEO, so no warning.
  await tx.execute(sql`
    UPDATE ${stage} SET manager_external_id = NULL
    WHERE ${inRun()} AND manager_external_id = external_id
  `)
  const links = await tx.execute<{ id: string; manager: string }>(sql`
    SELECT external_id AS id, manager_external_id AS manager FROM ${stage}
    WHERE ${inRun()} AND manager_external_id IS NOT NULL
  `)
  const looped = findReportingLoopMembers(new Map(links.map((link) => [link.id, link.manager])))
  if (looped.size)
    record(
      await tx.execute<IssueDetails>(sql`
        UPDATE ${stage} s SET manager_external_id = NULL
        FROM jsonb_array_elements_text(${JSON.stringify([...looped])}::text::jsonb) AS l(id)
        WHERE ${inRun('s')} AND s.external_id = l.id
        RETURNING s.external_id AS "externalId", 'manager_cleared' AS kind, s.email, s.login, s.name,
          s.title, NULL::text[] AS fields, NULL AS resolution
      `)
    )
  // A person with an ancestor at least N steps away in an N-person directory must be in or below a cycle.
  const [graph] = await tx.execute<{ hasCycle: boolean }>(sql`
    WITH RECURSIVE size AS (
      SELECT count(*) AS n FROM ${stage} WHERE ${inRun()}
    ), jumps(distance, id, ancestor) AS (
      SELECT 1::bigint, external_id, manager_external_id FROM ${stage}
      WHERE ${inRun()} AND manager_external_id IS NOT NULL
      UNION ALL
      SELECT distance * 2, child, next FROM (
        SELECT j.distance, ref.child, max(ref.parent) OVER (PARTITION BY ref.id) AS next
        FROM jumps j CROSS JOIN size CROSS JOIN LATERAL (
          VALUES (j.id, NULL::text, j.ancestor), (j.ancestor, j.id, NULL::text)
        ) ref(id, child, parent)
        WHERE j.distance < size.n
      ) doubled WHERE child IS NOT NULL AND next IS NOT NULL
    )
    SELECT EXISTS (SELECT 1 FROM jumps CROSS JOIN size WHERE distance >= size.n) AS "hasCycle"
  `)
  if (graph.hasCycle)
    throw new OrchestrationError(
      'internal',
      'A reporting loop remained after its links were cleared.'
    )

  record(
    await tx.execute<IssueDetails>(sql`
      SELECT external_id AS "externalId", 'field_cleared' AS kind, email, login, name, title,
        to_jsonb(issue_fields) AS fields, NULL AS resolution
      FROM ${stage} WHERE ${inRun()} AND issue = 'field_cleared'
    `),
    restoredIds
  )

  await tx.execute(sql`
    INSERT INTO ${entry} AS live (id,organization_id,source,external_id,email,name,title,department,location,start_date,timezone,
      cost_center,division,employee_type,manager_external_id)
    SELECT s.proposed_id, s.organization_id, ${source}, s.external_id, s.email, s.name, s.title, s.department, s.location,
      s.start_date, s.timezone, s.cost_center, s.division, s.employee_type, s.manager_external_id
    FROM ${stage} s
    WHERE ${inRun('s')}
    ON CONFLICT (organization_id,external_id) DO UPDATE SET email=excluded.email, name=excluded.name, title=excluded.title,
      department=excluded.department, location=excluded.location, start_date=excluded.start_date,
      timezone=excluded.timezone, cost_center=excluded.cost_center, division=excluded.division,
      employee_type=excluded.employee_type, manager_external_id=excluded.manager_external_id
    WHERE (live.email,live.name,live.title,live.department,live.location,live.start_date,live.timezone,live.cost_center,
        live.division,live.employee_type,live.manager_external_id)
      IS DISTINCT FROM (excluded.email,excluded.name,excluded.title,excluded.department,excluded.location,excluded.start_date,
        excluded.timezone,excluded.cost_center,excluded.division,excluded.employee_type,excluded.manager_external_id)
  `)
  // Physical row IDs live only within this statement and keep deletion independent of directory-wide join estimates.
  await tx.execute(sql`
    WITH entries AS (
      SELECT external_id, ctid AS target FROM ${entry} WHERE organization_id = ${run.organizationId}
      UNION ALL
      SELECT external_id, NULL::tid FROM ${stage} WHERE ${inRun()}
    ), classified AS (
      SELECT target, bool_or(target IS NULL) OVER (PARTITION BY external_id) AS present FROM entries
    )
    DELETE FROM ${entry} live USING classified c
    WHERE c.target IS NOT NULL AND NOT c.present AND live.ctid = c.target
  `)

  // An issue the previous publish also recorded keeps its first-seen time, and one whose details
  // are unchanged is not rewritten, so an hourly sync of a steady directory writes no issue rows.
  await tx.execute(sql`
    WITH incoming AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(issues)}::text::jsonb) AS i(
        "externalId" text, kind text, email text, login text, name text, title text, fields text[],
        resolution text, reference text, "keptPrevious" boolean)
    ), resolved AS (
      DELETE FROM ${issue} t WHERE t.organization_id = ${run.organizationId}
        AND NOT EXISTS (SELECT 1 FROM incoming i WHERE i."externalId" = t.external_id AND i.kind = t.kind)
    )
    INSERT INTO ${issue} AS t (organization_id,external_id,kind,email,login,name,title,fields,resolution,reference,kept_previous)
    SELECT ${run.organizationId}, "externalId", kind, email, login, name, title, fields, resolution, reference, "keptPrevious"
    FROM incoming
    ON CONFLICT (organization_id,external_id,kind) DO UPDATE SET email=excluded.email, login=excluded.login,
      name=excluded.name, title=excluded.title, fields=excluded.fields, resolution=excluded.resolution,
      reference=excluded.reference, kept_previous=excluded.kept_previous
    WHERE (t.email, t.login, t.name, t.title, t.fields, t.resolution, t.reference, t.kept_previous)
      IS DISTINCT FROM (excluded.email, excluded.login, excluded.name, excluded.title, excluded.fields,
        excluded.resolution, excluded.reference, excluded.kept_previous)
  `)
}
