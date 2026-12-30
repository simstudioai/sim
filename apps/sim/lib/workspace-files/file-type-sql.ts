import { type SQL, sql, type SQLWrapper } from 'drizzle-orm'
import {
  EXTENSION_TO_MIME,
  GENERIC_MIME_TYPES,
  resolveEffectiveMimeType,
} from '@/lib/uploads/utils/file'
import { SUPPORTED_DOCUMENT_EXTENSIONS } from '@/lib/uploads/utils/validation'
import {
  CODE_MARK_EXTENSIONS,
  FILE_BROWSER_MIME_LABELS,
  FILE_BROWSER_SIZE_BOUNDARIES,
  type FileBrowserSize,
  type FileBrowserType,
  NON_CODE_MIME_TYPES,
} from '@/lib/workspace-files/browser'

/**
 * The SQL the file browsers classify, label, and bucket files with — one spelling of the rules
 * `resolveEffectiveMimeType`, `fileBrowserTypeLabel`, and the browsers' filters apply, so the
 * Files page and the Project files page cannot drift apart.
 */

/** Each known extension's own MIME type: what a file declaring no format resolves to. */
const EFFECTIVE_EXTENSION_MIMES = JSON.stringify(
  Object.fromEntries(
    Object.keys(EXTENSION_TO_MIME).map((extension) => [
      extension,
      resolveEffectiveMimeType(null, `file.${extension}`),
    ])
  )
)
const LABELS = JSON.stringify(FILE_BROWSER_MIME_LABELS)
const GENERIC_MIME = resolveEffectiveMimeType(null, 'file')

function list(values: readonly string[]): SQL {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `
  )
}

/** The extension `getFileExtension` reads: after the last `.`, lowercased; `''` without one. */
export function fileExtensionSql(name: SQLWrapper): SQL<string> {
  return sql<string>`(case when strpos(${name}, '.') > 0 then lower(regexp_replace(${name}, '^.*[.]', '')) else '' end)`
}

/** The stored type as `normalizeMimeType` reads it: lowercased, parameters dropped, trimmed. */
export function declaredMimeSql(contentType: SQLWrapper): SQL<string> {
  return sql<string>`lower(btrim(split_part(coalesce(${contentType}, ''), ';', 1)))`
}

/**
 * The effective MIME type: `declared` (from {@link declaredMimeSql}) when it names a format,
 * else the extension's own — `resolveEffectiveMimeType` over `normalizeMimeType`'s reading.
 */
export function effectiveMimeSql(declared: SQL, extension: SQL): SQL<string> {
  return sql<string>`(case when ${declared} not in ('', ${list([...GENERIC_MIME_TYPES])}) then ${declared}
    else coalesce(${EFFECTIVE_EXTENSION_MIMES}::jsonb ->> ${extension}, ${GENERIC_MIME}) end)`
}

/** Whether a file of effective MIME type `mime` reads as code (see `readsAsCode`). */
function readsAsCodeSql(mime: SQL, extension: SQL, name: SQLWrapper): SQL {
  return sql`(case when ${extension} <> '' then ${extension} else lower(${name}) end in (${list(CODE_MARK_EXTENSIONS)}) and (${mime} = 'text/plain' or ${mime} like 'video/%'
    or (${LABELS}::jsonb ->> ${mime} is null and ${mime} not like 'audio/%' and ${mime} not like 'image/%'
      and ${mime} not in (${list(NON_CODE_MIME_TYPES)}))))`
}

/** The Type column label for a file of effective MIME type `mime` (see `fileBrowserTypeLabel`). */
export function fileTypeLabelSql(
  mime: SQL,
  extension: SQL,
  contentType: SQLWrapper,
  name: SQLWrapper
): SQL<string> {
  return sql<string>`case when ${readsAsCodeSql(mime, extension, name)} then 'Code' else coalesce(${LABELS}::jsonb ->> ${mime},
    case when ${mime} like 'audio/%' then 'Audio' when ${mime} like 'video/%' then 'Video'
      when ${mime} like 'image/%' then 'Image' when ${extension} <> '' then upper(${extension})
      else coalesce(${contentType}, 'File') end) end`
}

/** Whether a file of effective MIME type `mime` is of `kind` (see `fileBrowserKinds`). */
export function fileKindSql(kind: FileBrowserType, mime: SQL, extension: SQL): SQL {
  if (kind === 'document') return sql`${extension} in (${list(SUPPORTED_DOCUMENT_EXTENSIONS)})`
  return sql`${mime} like ${`${kind}/%`}`
}

export function fileSizeBucketSql(bucket: FileBrowserSize, size: SQL): SQL {
  if (bucket === 'small') return sql`${size} < ${FILE_BROWSER_SIZE_BOUNDARIES.small}`
  if (bucket === 'medium') {
    return sql`${size} >= ${FILE_BROWSER_SIZE_BOUNDARIES.small} and ${size} <= ${FILE_BROWSER_SIZE_BOUNDARIES.medium}`
  }
  return sql`${size} > ${FILE_BROWSER_SIZE_BOUNDARIES.medium}`
}
