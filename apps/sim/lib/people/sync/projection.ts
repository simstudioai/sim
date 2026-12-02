import {
  peopleDirectoryEntry as entry,
  peopleDirectoryIssue as issue,
  peopleDirectoryStage as stage,
  peopleDirectorySync as sync,
} from '@sim/db/schema'
import { and, eq, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import type { StageRun } from '@/lib/people/sync/stage'

type IssueRow = Omit<typeof issue.$inferInsert, 'organizationId' | 'since'> & {
  keptPrevious: boolean
}

type AccountDetails = {
  externalId: string
  email: string | null
  login: string | null
  name: string
  title: string | null
}

/**
 * Everyone on a reporting loop, self-managers included. Each person has at most one manager, so
 * one walk that marks each person as on the current path or finished finds every loop once.
 */
function reportingLoopMembers(links: readonly { id: string; manager: string }[]): string[] {
  const managerOf = new Map(links.map((link) => [link.id, link.manager]))
  const finished = new Set<string>()
  const members: string[] = []
  for (const start of managerOf.keys()) {
    if (finished.has(start)) continue
    const path: string[] = []
    const onPath = new Set<string>()
    let current: string | undefined = start
    while (current !== undefined && !finished.has(current) && !onPath.has(current)) {
      onPath.add(current)
      path.push(current)
      current = managerOf.get(current)
    }
    if (current !== undefined && onPath.has(current))
      members.push(...path.slice(path.indexOf(current)))
    for (const id of path) finished.add(id)
  }
  return members
}

/**
 * Publishes one finished generation atomically. Existing external identities retain their public
 * People IDs. An account the source returned unusable is skipped, or keeps its last published
 * version when it is already in the chart; a shared email is settled by the account whose login is
 * that email, or held for review; reporting loops lose their links. The organization's issue list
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
  const inRun = sql`organization_id = ${run.organizationId} AND run_id = ${run.runId}`
  const issues: IssueRow[] = []

  // Shared emails: the one account whose login is the email keeps it and the others drop out;
  // with no such account, or several, every account in the group waits for review.
  const shared = await tx.execute<AccountDetails & { resolution: 'auto' | 'needs_review' }>(sql`
    WITH readable AS (
      SELECT external_id, email, coalesce(lower(login) = email, false) AS login_matches FROM ${stage}
      WHERE ${inRun} AND email IS NOT NULL AND issue IS DISTINCT FROM 'invalid_email'
    ), groups AS (
      SELECT email, count(*) FILTER (WHERE login_matches) = 1 AS settled FROM readable
      GROUP BY email HAVING count(*) > 1
    ), members AS (
      SELECT r.external_id, g.settled, g.settled AND r.login_matches AS chosen
      FROM readable r JOIN groups g USING (email)
    ), dropped AS (
      DELETE FROM ${stage} s USING members m
      WHERE s.organization_id = ${run.organizationId} AND s.run_id = ${run.runId}
        AND s.external_id = m.external_id AND m.settled AND NOT m.chosen
      RETURNING s.external_id, s.email, s.login, s.name, s.title
    ), held AS (
      UPDATE ${stage} s SET issue = 'duplicate_email', issue_field = NULL FROM members m
      WHERE s.organization_id = ${run.organizationId} AND s.run_id = ${run.runId}
        AND s.external_id = m.external_id AND NOT m.settled
      RETURNING s.external_id, s.email, s.login, s.name, s.title
    )
    SELECT external_id AS "externalId", email, login, name, title, 'auto' AS resolution FROM dropped
    UNION ALL
    SELECT external_id, email, login, name, title, 'needs_review' FROM held
  `)

  // An unpublishable account already in the chart keeps its last published version, unless a
  // freshly read account now has its email, so chart emails stay unique. Entries an earlier release
  // published with one email keep only the longest-standing of them.
  const unreadable = await tx.execute<AccountDetails>(sql`
    SELECT external_id AS "externalId", email, login, name, title FROM ${stage}
    WHERE ${inRun} AND issue = 'invalid_email'
  `)
  const kept = await tx.execute<{ externalId: string }>(sql`
    UPDATE ${stage} s SET email = e.email, name = e.name, title = e.title, department = e.department,
      location = e.location, start_date = e.start_date, timezone = e.timezone,
      manager_external_id = e.manager_external_id, issue = NULL, issue_field = NULL
    FROM ${entry} e
    WHERE s.organization_id = ${run.organizationId} AND s.run_id = ${run.runId}
      AND s.issue IN ('invalid_email', 'duplicate_email')
      AND e.organization_id = s.organization_id AND e.external_id = s.external_id
      AND NOT EXISTS (
        SELECT 1 FROM ${stage} fresh
        WHERE fresh.organization_id = s.organization_id AND fresh.run_id = s.run_id
          AND fresh.email = e.email AND (fresh.issue IS NULL OR fresh.issue = 'field_cleared')
      )
      AND NOT EXISTS (
        SELECT 1 FROM ${stage} other JOIN ${entry} oe
          ON oe.organization_id = other.organization_id AND oe.external_id = other.external_id
        WHERE other.organization_id = s.organization_id AND other.run_id = s.run_id
          AND other.issue IN ('invalid_email', 'duplicate_email') AND oe.email = e.email
          AND (oe.created_at, oe.id) < (e.created_at, e.id)
      )
    RETURNING s.external_id AS "externalId"
  `)
  const keptIds = new Set(kept.map((row) => row.externalId))
  for (const row of shared)
    issues.push({
      ...row,
      kind: 'duplicate_email',
      field: null,
      keptPrevious: row.resolution === 'needs_review' && keptIds.has(row.externalId),
    })
  for (const row of unreadable)
    issues.push({
      ...row,
      kind: 'invalid_email',
      field: null,
      resolution: null,
      keptPrevious: keptIds.has(row.externalId),
    })
  // A field the source gave unreadably keeps its value from the chart for an account already in it.
  const restored = await tx.execute<{ externalId: string }>(sql`
    UPDATE ${stage} s SET
      title = CASE WHEN 'title' = ANY(string_to_array(s.issue_field, ',')) THEN e.title ELSE s.title END,
      department = CASE WHEN 'department' = ANY(string_to_array(s.issue_field, ',')) THEN e.department ELSE s.department END,
      location = CASE WHEN 'location' = ANY(string_to_array(s.issue_field, ',')) THEN e.location ELSE s.location END,
      manager_external_id = CASE WHEN 'manager' = ANY(string_to_array(s.issue_field, ','))
        THEN e.manager_external_id ELSE s.manager_external_id END
    FROM ${entry} e
    WHERE s.organization_id = ${run.organizationId} AND s.run_id = ${run.runId} AND s.issue = 'field_cleared'
      AND e.organization_id = s.organization_id AND e.external_id = s.external_id
    RETURNING s.external_id AS "externalId"
  `)
  const restoredIds = new Set(restored.map((row) => row.externalId))
  await tx.execute(
    sql`DELETE FROM ${stage} WHERE ${inRun} AND issue IN ('invalid_email', 'duplicate_email')`
  )

  // Reports of a skipped or departed manager move to the top of the chart.
  await tx.execute(sql`
    WITH refs AS (
      SELECT external_id AS id, NULL::tid AS child FROM ${stage} WHERE ${inRun}
      UNION ALL
      SELECT manager_external_id, ctid FROM ${stage} WHERE ${inRun} AND manager_external_id IS NOT NULL
    ), classified AS (
      SELECT child, bool_or(child IS NULL) OVER (PARTITION BY id) AS present FROM refs
    )
    UPDATE ${stage} s SET manager_external_id = NULL FROM classified c
    WHERE c.child IS NOT NULL AND NOT c.present AND s.ctid = c.child
  `)

  const links = await tx.execute<{ id: string; manager: string }>(sql`
    SELECT external_id AS id, manager_external_id AS manager FROM ${stage}
    WHERE ${inRun} AND manager_external_id IS NOT NULL
  `)
  const looped = reportingLoopMembers(links)
  if (looped.length) {
    const cleared = await tx.execute<AccountDetails>(sql`
      UPDATE ${stage} s SET manager_external_id = NULL
      FROM jsonb_array_elements_text(${JSON.stringify(looped)}::text::jsonb) AS l(id)
      WHERE s.organization_id = ${run.organizationId} AND s.run_id = ${run.runId} AND s.external_id = l.id
      RETURNING s.external_id AS "externalId", s.email, s.login, s.name, s.title
    `)
    for (const row of cleared)
      issues.push({
        ...row,
        kind: 'manager_cleared',
        field: null,
        resolution: null,
        keptPrevious: false,
      })
  }
  // A person with an ancestor at least N steps away in an N-person directory must be in or below a cycle.
  const [graph] = await tx.execute<{ hasCycle: boolean }>(sql`
    WITH RECURSIVE size AS (
      SELECT count(*) AS n FROM ${stage} WHERE ${inRun}
    ), jumps(distance, id, ancestor) AS (
      SELECT 1::bigint, external_id, manager_external_id FROM ${stage}
      WHERE ${inRun} AND manager_external_id IS NOT NULL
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

  const changed = await tx.execute<AccountDetails & { field: string }>(sql`
    SELECT external_id AS "externalId", email, login, name, title, issue_field AS field FROM ${stage}
    WHERE ${inRun} AND issue = 'field_cleared'
  `)
  for (const row of changed)
    issues.push({
      ...row,
      kind: 'field_cleared',
      resolution: null,
      keptPrevious: restoredIds.has(row.externalId),
    })

  await tx.execute(sql`
    INSERT INTO ${entry} AS live (id,organization_id,source,external_id,email,name,title,department,location,start_date,timezone,manager_external_id)
    SELECT s.proposed_id, s.organization_id, ${source}, s.external_id, s.email, s.name, s.title, s.department, s.location,
      s.start_date, s.timezone, s.manager_external_id
    FROM ${stage} s
    WHERE s.organization_id = ${run.organizationId} AND s.run_id = ${run.runId}
    ON CONFLICT (organization_id,external_id) DO UPDATE SET email=excluded.email, name=excluded.name, title=excluded.title,
      department=excluded.department, location=excluded.location, start_date=excluded.start_date,
      timezone=excluded.timezone, manager_external_id=excluded.manager_external_id
    WHERE (live.email,live.name,live.title,live.department,live.location,live.start_date,live.timezone,live.manager_external_id)
      IS DISTINCT FROM (excluded.email,excluded.name,excluded.title,excluded.department,excluded.location,excluded.start_date,
        excluded.timezone,excluded.manager_external_id)
  `)
  // Physical row IDs live only within this statement and keep deletion independent of directory-wide join estimates.
  await tx.execute(sql`
    WITH entries AS (
      SELECT external_id, ctid AS target FROM ${entry} WHERE organization_id = ${run.organizationId}
      UNION ALL
      SELECT external_id, NULL::tid FROM ${stage} WHERE ${inRun}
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
        "externalId" text, kind text, email text, login text, name text, title text, field text,
        resolution text, "keptPrevious" boolean)
    ), resolved AS (
      DELETE FROM ${issue} t WHERE t.organization_id = ${run.organizationId}
        AND NOT EXISTS (SELECT 1 FROM incoming i WHERE i."externalId" = t.external_id AND i.kind = t.kind)
    )
    INSERT INTO ${issue} AS t (organization_id,external_id,kind,email,login,name,title,field,resolution,kept_previous)
    SELECT ${run.organizationId}, "externalId", kind, email, login, name, title, field, resolution, "keptPrevious"
    FROM incoming
    ON CONFLICT (organization_id,external_id,kind) DO UPDATE SET email=excluded.email, login=excluded.login,
      name=excluded.name, title=excluded.title, field=excluded.field, resolution=excluded.resolution,
      kept_previous=excluded.kept_previous
    WHERE (t.email, t.login, t.name, t.title, t.field, t.resolution, t.kept_previous)
      IS DISTINCT FROM (excluded.email, excluded.login, excluded.name, excluded.title, excluded.field,
        excluded.resolution, excluded.kept_previous)
  `)
}
