import {
  foldedEmail,
  member,
  peopleDirectoryStage,
  scimConnection,
  scimUser,
  user,
} from '@sim/db/schema'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { PEOPLE_IMPORT_MAX_ROWS } from '@/lib/api/contracts/people'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { managerFinder } from '@/lib/people/manager-reference'
import { DIRECTORY_TEXT_MAX_LENGTH, PROFILE_TEXT_MAX_LENGTH } from '@/lib/people/validation'
import { isScimEntitledForOrganization } from '@/ee/scim/lib/entitlement'

const WHITESPACE = sql.raw(`' ' || chr(9) || chr(10) || chr(13)`)

/**
 * An employee number trimmed of whitespace, or null when empty or longer than any reference it could
 * answer. It is never shortened, since a shortened number could match someone else's reference.
 */
const employeeNumber = sql<string | null>`(select value
  from btrim(${scimUser.attributes} #>> '{enterprise,employeeNumber}', ${WHITESPACE}) value
  where char_length(value) between 1 and ${DIRECTORY_TEXT_MAX_LENGTH})`

/**
 * A manager reference trimmed of whitespace, cut one character beyond the longest key so an oversized
 * one still counts as matching nobody without ever matching someone.
 */
const managerReference = sql<string | null>`nullif(left(btrim(
  ${scimUser.attributes} #>> '{enterprise,manager,value}', ${WHITESPACE}), ${DIRECTORY_TEXT_MAX_LENGTH + 1}), '')`

/** The username trimmed of whitespace, or null when longer than any reference it could answer. */
const login = sql<string | null>`(select value
  from btrim(${scimUser.userName}, ${WHITESPACE}) value
  where char_length(value) <= ${DIRECTORY_TEXT_MAX_LENGTH})`

/** A string core attribute SCIM keeps in `extra`, matched by name ignoring case, trimmed and cut to `max`. */
function extraAttribute(name: string, max: number) {
  return sql<string | null>`(select nullif(rtrim(left(trim(entry.value #>> '{}'),${max})),'')
      from jsonb_each(${scimUser.attributes}->'extra') entry
      where lower(entry.key)=${name} and jsonb_typeof(entry.value)='string' order by entry.key limit 1)`
}

/** An enterprise extension attribute, trimmed and cut to `max`. */
function enterpriseAttribute(name: 'department' | 'costCenter' | 'division', max: number) {
  return sql<
    string | null
  >`rtrim(left(trim(${scimUser.attributes} #>> ${sql.raw(`'{enterprise,${name}}'`)}),${max}))`
}

/** Whether `extra` holds the attribute only as a value that isn't text, which a read leaves empty. */
function extraAttributeUnreadable(name: string) {
  return sql<boolean>`(exists(select 1 from jsonb_each(${scimUser.attributes}->'extra') entry
      where lower(entry.key)=${name} and jsonb_typeof(entry.value) not in ('string','null'))
    and not exists(select 1 from jsonb_each(${scimUser.attributes}->'extra') entry
      where lower(entry.key)=${name} and jsonb_typeof(entry.value)='string'))`
}

function projectedPeople(
  tx: DbTransaction,
  organizationId: string,
  connectionId: string,
  memberOnly: boolean
) {
  // A member import flags text over its limit; a directory read shortens display text to its own.
  const max = memberOnly ? PROFILE_TEXT_MAX_LENGTH + 1 : DIRECTORY_TEXT_MAX_LENGTH
  return tx
    .select({
      id: scimUser.id,
      email: sql<string>`left(${foldedEmail(user.email)},321)`,
      name: sql<string>`left(coalesce(nullif(case when ${scimUser.attributes}->>'displayNameSource' = 'provider'
      then ${scimUser.attributes}->>'displayName' end,''),nullif(${scimUser.attributes} #>> '{name,formatted}',''),${user.name}),512)`,
      location: memberOnly
        ? sql<null>`null`
        : sql<string | null>`(select left(coalesce(
        nullif(concat_ws(', ',nullif(address->>'locality',''),nullif(address->>'region',''),nullif(address->>'country','')),''),
        nullif(address->>'formatted','')), ${max})
      from jsonb_array_elements(case when jsonb_typeof(${scimUser.attributes} #> '{extra,addresses}')='array'
        then ${scimUser.attributes} #> '{extra,addresses}' else '[]'::jsonb end) with ordinality as a(address,idx)
      where lower(address->>'type')='work' order by case when address->>'primary'='true' then 0 else 1 end, idx limit 1)`,
      title: extraAttribute('title', max),
      timezone: memberOnly ? sql<null>`null` : extraAttribute('timezone', 64),
      department: enterpriseAttribute('department', max),
      manager: managerReference,
      login,
      titleUnreadable: memberOnly ? sql<boolean>`false` : extraAttributeUnreadable('title'),
      employeeNumber,
      costCenter: memberOnly ? sql<null>`null` : enterpriseAttribute('costCenter', max),
      division: memberOnly ? sql<null>`null` : enterpriseAttribute('division', max),
      employeeType: memberOnly ? sql<null>`null` : extraAttribute('usertype', max),
      sourceKey: memberOnly
        ? sql<null>`null`
        : sql<string | null>`'scim:' || nullif(${scimUser.externalId},'')`,
    })
    .from(scimUser)
    .innerJoin(user, eq(user.id, scimUser.userId))
    .where(
      and(
        eq(scimUser.connectionId, connectionId),
        eq(scimUser.active, true),
        isNull(user.suspendedAt),
        memberOnly
          ? sql`exists(select 1 from ${member} where ${member.userId}=${scimUser.userId} and ${member.organizationId}=${organizationId})`
          : undefined
      )
    )
}

/**
 * Every active account on the connection a manager reference could name, members or not, so a one-time
 * import judges a match and an ambiguous one against the same accounts a directory sync does.
 */
async function managerCandidates(tx: DbTransaction, connectionId: string, references: string[]) {
  if (!references.length) return []
  const named = sql`(select jsonb_array_elements_text(${JSON.stringify(references)}::text::jsonb))`
  const folded = sql`(select lower(value) from jsonb_array_elements_text(${JSON.stringify(references)}::text::jsonb) value)`
  return tx
    .select({
      externalId: scimUser.id,
      email: foldedEmail(user.email),
      login,
      employeeNumber,
    })
    .from(scimUser)
    .innerJoin(user, eq(user.id, scimUser.userId))
    .where(
      and(
        eq(scimUser.connectionId, connectionId),
        eq(scimUser.active, true),
        isNull(user.suspendedAt),
        sql`(${scimUser.id} in ${named} or ${foldedEmail(user.email)} in ${folded}
          or lower(${login}) in ${folded} or lower(${employeeNumber}) in ${folded})`
      )
    )
}

export async function readProvisionedProfiles(
  tx: DbTransaction,
  organizationId: string,
  apply: boolean
) {
  const connectionQuery = tx
    .select({ id: scimConnection.id })
    .from(scimConnection)
    .where(
      and(eq(scimConnection.organizationId, organizationId), eq(scimConnection.status, 'active'))
    )
  const [connection] = await (apply ? connectionQuery.for('share') : connectionQuery)
  if (!connection)
    throw new OrchestrationError(
      apply ? 'conflict' : 'validation',
      apply
        ? 'The provisioning connection is no longer active. Reconnect the directory and preview the import again.'
        : 'Enable directory provisioning before importing profiles'
    )
  const profiles = await projectedPeople(tx, organizationId, connection.id, true)
    .orderBy(scimUser.orderKey, scimUser.id)
    .limit(PEOPLE_IMPORT_MAX_ROWS + 1)
  if (profiles.length > PEOPLE_IMPORT_MAX_ROWS)
    throw new OrchestrationError(
      'validation',
      'One-time imports support up to 10,000 people. Use Directory sync for a larger directory.'
    )
  const findManager = managerFinder(
    await managerCandidates(
      tx,
      connection.id,
      profiles.flatMap((profile) => (profile.manager ? [profile.manager] : []))
    )
  )
  const rows = profiles.map((profile) => {
    const row: Record<string, string> = { email: profile.email }
    if (profile.title?.trim()) row.title = profile.title
    if (profile.department?.trim()) row.department = profile.department
    if (profile.manager) {
      const manager = findManager(profile.manager)
      if (manager?.externalId !== profile.id)
        row.managerEmail = manager?.email || '(unavailable in this directory)'
    }
    return row
  })
  return {
    rows,
    headers: ['email', 'title', 'department', 'managerEmail'],
    sourceId: connection.id,
  }
}

/**
 * Holds provisioning status through publication; null means an administrator paused the source.
 * SCIM records a time zone as free text, so it is staged only when Postgres knows it, in the
 * catalog's own spelling whatever its case; person reads then take stored zones as they are. An
 * account without a valid email is staged with its issue for publication to settle, as a provider
 * read stages it, and a title sent as something other than text is staged as a cleared field. A
 * person the provider gives an `externalId` is staged with it as their source key, which change
 * history knows them by when the provider deletes and recreates them under a new record; its prefix
 * keeps it from ever equalling a SCIM record ID, which keys everyone else.
 */
export async function stageScimDirectory(
  tx: DbTransaction,
  organizationId: string,
  runId: string,
  expectedConnectionId: string
): Promise<number | null> {
  const [connection] = await tx
    .select({ status: scimConnection.status })
    .from(scimConnection)
    .where(
      and(
        eq(scimConnection.id, expectedConnectionId),
        eq(scimConnection.organizationId, organizationId)
      )
    )
    .for('share')
  if (!connection || (connection.status !== 'active' && connection.status !== 'disabled'))
    throw new OrchestrationError(
      'conflict',
      'The provisioning connection changed. Reconnect the directory.'
    )
  if (connection.status === 'disabled') return null
  if (!(await isScimEntitledForOrganization(organizationId, tx)))
    throw new OrchestrationError(
      'forbidden',
      'Directory provisioning is unavailable for this organization.'
    )
  const source = projectedPeople(tx, organizationId, expectedConnectionId, false)
  const [result] = await tx.execute<{ complete: boolean; total: string }>(sql`
    WITH source(external_id,email,name,location,title,timezone,department,manager_external_id,login,title_unreadable,employee_number,
      cost_center,division,employee_type,source_key) AS (${source}),
    zones AS (SELECT lower(name) AS zone_key, min(name) AS zone_name FROM pg_timezone_names GROUP BY 1),
    checked AS (
      SELECT source.*,
        coalesce(char_length(email) <= 320 AND email ~ ${z.regexes.email.source}, false) AS usable
      FROM source
    ),
    staged AS (
      INSERT INTO ${peopleDirectoryStage} (organization_id,run_id,external_id,proposed_id,email,login,employee_number,
        issue,issue_fields,name,title,department,location,timezone,cost_center,division,employee_type,manager_external_id,source_key,
        reports_complete)
      SELECT ${organizationId},${runId},external_id,gen_random_uuid()::text,
             CASE WHEN usable THEN email ELSE nullif(left(email,320),'') END,
             nullif(login,''),employee_number,
             CASE WHEN NOT usable THEN 'invalid_email' WHEN title_unreadable THEN 'field_cleared' END,
             CASE WHEN usable AND title_unreadable THEN ARRAY['title'] END,
             coalesce(nullif(btrim(name),''),nullif(email,''),external_id),nullif(title,''),
             nullif(department,''),nullif(location,''),
             zones.zone_name,nullif(cost_center,''),nullif(division,''),nullif(employee_type,''),
             nullif(manager_external_id,''),source_key,true
      FROM checked LEFT JOIN zones ON zones.zone_key = lower(btrim(checked.timezone))
      WHERE char_length(external_id) BETWEEN 1 AND 512
      ON CONFLICT DO NOTHING RETURNING 1
    ), counts AS (SELECT (SELECT count(*) FROM source) AS expected,(SELECT count(*) FROM staged) AS actual)
    SELECT expected=actual AS complete, actual::text AS total FROM counts
  `)
  if (!result?.complete)
    throw new OrchestrationError(
      'validation',
      'The directory returned an invalid user ID. Correct the source and sync again.'
    )
  return Number(result.total)
}
