import {
  workspaceFileSearchChunk,
  workspaceFileSearchRevision,
  workspaceFiles,
} from '@sim/db/schema'
import { escapeLikePattern, escapeRegExp } from '@sim/utils/string'
import { and, asc, type Column, eq, ilike, isNull, like, or, type SQL, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import type { EditableFileOwner } from '@/lib/workspace-files/ownership'
import {
  FILE_SEARCH_CANDIDATE_LITERAL_CHARS,
  FILE_SEARCH_CANDIDATE_PAGE_SIZE,
  FILE_SEARCH_CANDIDATE_PROBE_SIZE,
} from '@/lib/workspace-files/search/constants'
import { planFragmentLookup } from '@/lib/workspace-files/search/fragment-lookup'
import type { CompiledFileSearchPattern } from '@/lib/workspace-files/search/pattern'
import {
  currentFileSearchDependencies,
  fileSearchOwnerCondition,
  searchableFileCondition,
} from '@/lib/workspace-files/search/scope'
import { buildMatchExpression } from '@/lib/workspace-files/search/sql-pattern'

export interface FileSearchCandidate {
  fileId: string
  fileName: string
  fileKey: string
  ownerUserId: string | null
  contentUpdatedAt: Date
  buildId: string
  ordinal: number
  lineStart: number
  fragment: boolean
}

interface CandidateScope {
  owner: EditableFileOwner
  pattern: CompiledFileSearchPattern
  folderPredicate?: SQL
}

interface CandidateCursor {
  name: string
  id: string
  lineStart: number
}

/**
 * Native regex on complete-line blocks; necessary literals across overlapping long-line fragments.
 *
 * A regular chunk holds whole lines, so the trigram index finds it by the full pattern. A fragment
 * is found by the parts of each necessary literal and kept only when the edge check allows it, as
 * {@link planFragmentLookup} explains. The two branches share no condition, so PostgreSQL cannot
 * factor a condition back out of them and probe the index with it alone. Regex mode keeps a
 * three-character seed beside the pattern, spelled as a regex for that reason, so a pattern too
 * complex for trigram extraction still narrows the lookup.
 */
function candidatePredicate(pattern: CompiledFileSearchPattern): SQL {
  const chunk = workspaceFileSearchChunk
  const literals = pattern.candidateLiterals
  /** Regex mode tests literals with the regex operators, so case folds as the pattern's does. */
  const contains = (text: Column | SQL, literal: string) => {
    if (pattern.mode === 'exact')
      return (pattern.caseSensitive ? like : ilike)(text, `%${escapeLikePattern(literal)}%`)
    return pattern.caseSensitive
      ? sql`${text} ~ ${escapeRegExp(literal)}`
      : sql`${text} ~* ${escapeRegExp(literal)}`
  }
  const fragmentMatch =
    literals === null
      ? sql`true`
      : or(
          ...literals.map((text) => {
            const { literal, parts, edge } = planFragmentLookup(text)
            const found = or(...parts.map((part) => contains(chunk.content, part)))
            if (edge === null) return found
            return and(
              found,
              or(
                contains(chunk.content, literal),
                contains(sql`right(${chunk.content}, ${edge})`, parts[0]),
                contains(sql`left(${chunk.content}, ${edge})`, parts[parts.length - 1])
              )
            )
          })
        )!
  const seeds =
    pattern.mode === 'regex' && literals !== null
      ? new Set(
          literals.map((literal) =>
            [...literal].slice(0, FILE_SEARCH_CANDIDATE_LITERAL_CHARS).join('')
          )
        )
      : []
  return or(
    and(eq(chunk.fragment, true), fragmentMatch),
    and(
      eq(chunk.fragment, false),
      or(...[...seeds].map((seed) => contains(chunk.content, seed))),
      buildMatchExpression(chunk.content, pattern, true)
    )
  )!
}

/**
 * Bounded unordered probe avoids sorting all matching text for broad queries.
 *
 * The limit applies to the owner's chunk candidates before they are joined to current revisions.
 * Joined first, PostgreSQL may hash every candidate, rechecking its text, before the limit can stop
 * it. Candidates of builds that are no longer current or lie outside the folder scope count toward
 * the limit, so a probe that fills it returns `null` and the caller scans files in order, where the
 * scope applies file by file.
 */
export async function probeFileSearchCandidates(
  tx: DbTransaction,
  { owner, pattern, folderPredicate }: CandidateScope
): Promise<FileSearchCandidate[] | null> {
  const candidate = tx
    .select({
      buildId: workspaceFileSearchChunk.buildId,
      ordinal: workspaceFileSearchChunk.ordinal,
      lineStart: workspaceFileSearchChunk.lineStart,
      fragment: workspaceFileSearchChunk.fragment,
    })
    .from(workspaceFileSearchChunk)
    .where(
      and(fileSearchOwnerCondition(workspaceFileSearchChunk, owner), candidatePredicate(pattern))
    )
    .limit(FILE_SEARCH_CANDIDATE_PROBE_SIZE + 1)
    .as('candidate')
  const rows = await tx
    .select({
      fileId: workspaceFiles.id,
      fileName: workspaceFiles.originalName,
      fileKey: workspaceFiles.key,
      ownerUserId: workspaceFiles.userId,
      contentUpdatedAt: workspaceFiles.contentUpdatedAt,
      buildId: candidate.buildId,
      ordinal: candidate.ordinal,
      lineStart: candidate.lineStart,
      fragment: candidate.fragment,
    })
    .from(candidate)
    .leftJoin(
      workspaceFileSearchRevision,
      and(
        eq(workspaceFileSearchRevision.buildId, candidate.buildId),
        fileSearchOwnerCondition(workspaceFileSearchRevision, owner),
        eq(workspaceFileSearchRevision.status, 'ready')
      )
    )
    .leftJoin(
      workspaceFiles,
      and(
        eq(workspaceFiles.id, workspaceFileSearchRevision.fileId),
        eq(workspaceFiles.contentUpdatedAt, workspaceFileSearchRevision.sourceContentUpdatedAt),
        searchableFileCondition(owner),
        currentFileSearchDependencies(workspaceFileSearchRevision.buildId, owner),
        isNull(workspaceFiles.deletedAt),
        folderPredicate
      )
    )
    .orderBy(
      asc(workspaceFiles.originalName),
      asc(workspaceFiles.id),
      asc(candidate.lineStart),
      asc(candidate.ordinal)
    )
  if (rows.length > FILE_SEARCH_CANDIDATE_PROBE_SIZE) return null
  return rows.flatMap(({ fileId, fileName, fileKey, contentUpdatedAt, ...row }) =>
    fileId === null || fileName === null || fileKey === null || contentUpdatedAt === null
      ? []
      : [{ ...row, fileId, fileName, fileKey, contentUpdatedAt }]
  )
}

/**
 * A parameterized build scan preserves file order and can stop after one candidate page.
 *
 * Each file's lookup must stay on the trigram index. Its plan is chosen once for every file from
 * average statistics, and when the trigram estimate rises, walking the file's line index in order
 * looks cheaper: it reads and detoasts every chunk of the file to test its text, a cost the planner
 * does not count. Fencing the filter behind `OFFSET 0` still leaves that walk the cheaper estimate,
 * so plain index scans are disabled for this one statement. Bitmap scans, the trigram index's only
 * kind, stay on, so a bitmap scan of the line index remains possible on small builds.
 */
export async function readOrderedFileSearchCandidates(
  tx: DbTransaction,
  { owner, pattern, folderPredicate }: CandidateScope,
  after?: CandidateCursor
): Promise<FileSearchCandidate[]> {
  /** OFFSET 0 preserves the ordered file input instead of flattening into a global text scan. */
  const files = tx
    .select({
      fileId: workspaceFiles.id,
      fileName: workspaceFiles.originalName,
      fileKey: workspaceFiles.key,
      ownerUserId: workspaceFiles.userId,
      contentUpdatedAt: workspaceFiles.contentUpdatedAt,
      buildId: workspaceFileSearchRevision.buildId,
    })
    .from(workspaceFiles)
    .innerJoin(
      workspaceFileSearchRevision,
      and(
        eq(workspaceFileSearchRevision.fileId, workspaceFiles.id),
        fileSearchOwnerCondition(workspaceFileSearchRevision, owner),
        eq(workspaceFileSearchRevision.sourceContentUpdatedAt, workspaceFiles.contentUpdatedAt),
        eq(workspaceFileSearchRevision.status, 'ready')
      )
    )
    .where(
      and(
        searchableFileCondition(owner),
        currentFileSearchDependencies(workspaceFileSearchRevision.buildId, owner),
        isNull(workspaceFiles.deletedAt),
        folderPredicate,
        after
          ? sql`(${workspaceFiles.originalName}, ${workspaceFiles.id}) >= (${after.name}, ${after.id})`
          : undefined
      )
    )
    .orderBy(asc(workspaceFiles.originalName), asc(workspaceFiles.id))
    .offset(0)
    .as('files')
  const chunks = tx
    .select({
      buildId: workspaceFileSearchChunk.buildId,
      ordinal: workspaceFileSearchChunk.ordinal,
      lineStart: workspaceFileSearchChunk.lineStart,
      fragment: workspaceFileSearchChunk.fragment,
    })
    .from(workspaceFileSearchChunk)
    .where(
      and(
        eq(workspaceFileSearchChunk.buildId, files.buildId),
        fileSearchOwnerCondition(workspaceFileSearchChunk, owner),
        candidatePredicate(pattern),
        after
          ? sql`(${files.fileName}, ${files.fileId}, ${workspaceFileSearchChunk.lineStart}) > (${after.name}, ${after.id}, ${after.lineStart})`
          : undefined
      )
    )
    .orderBy(asc(workspaceFileSearchChunk.lineStart), asc(workspaceFileSearchChunk.ordinal))
    .limit(FILE_SEARCH_CANDIDATE_PAGE_SIZE)
    .as('chunks')
  await tx.execute(sql`SET LOCAL enable_indexscan = off`)
  const rows = await tx
    .select({
      fileId: files.fileId,
      fileName: files.fileName,
      fileKey: files.fileKey,
      ownerUserId: files.ownerUserId,
      contentUpdatedAt: files.contentUpdatedAt,
      buildId: chunks.buildId,
      ordinal: chunks.ordinal,
      lineStart: chunks.lineStart,
      fragment: chunks.fragment,
    })
    .from(files)
    .innerJoinLateral(chunks, sql`true`)
    .orderBy(asc(files.fileName), asc(files.fileId), asc(chunks.lineStart), asc(chunks.ordinal))
    .limit(FILE_SEARCH_CANDIDATE_PAGE_SIZE)
  await tx.execute(sql`SET LOCAL enable_indexscan TO DEFAULT`)
  return rows
}
