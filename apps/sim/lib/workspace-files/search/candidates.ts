import {
  workspaceFileSearchChunk,
  workspaceFileSearchRevision,
  workspaceFiles,
} from '@sim/db/schema'
import { escapeLikePattern, escapeRegExp } from '@sim/utils/string'
import { and, asc, eq, isNull, or, type SQL, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import type { EditableFileOwner } from '@/lib/workspace-files/ownership'
import {
  FILE_SEARCH_CANDIDATE_PAGE_SIZE,
  FILE_SEARCH_CANDIDATE_PROBE_SIZE,
} from '@/lib/workspace-files/search/constants'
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
 * Only a fragment needs the short seed, since a match can straddle its overlap. A regular chunk
 * holds whole lines, so the trigram index finds it by the full pattern; the seed alone would also
 * select every chunk that merely shares the pattern's first characters. The two branches share no
 * condition, so PostgreSQL cannot factor a seed back out of them and probe the index with it alone.
 * Regex mode keeps the seed beside the pattern, spelled as a regex for that reason, so a pattern
 * too complex for trigram extraction still narrows the lookup as much as before.
 */
function candidatePredicate(pattern: CompiledFileSearchPattern): SQL {
  const chunk = workspaceFileSearchChunk
  const seeds = pattern.candidateSeeds
  const seedLike =
    seeds === null
      ? sql`true`
      : or(
          ...seeds.map((seed) => {
            const like = `%${escapeLikePattern(seed)}%`
            return pattern.caseSensitive
              ? sql`${chunk.content} LIKE ${like}`
              : sql`${chunk.content} ILIKE ${like}`
          })
        )!
  const seedRegex =
    pattern.mode === 'regex' && seeds !== null
      ? or(
          ...seeds.map((seed) =>
            pattern.caseSensitive
              ? sql`${chunk.content} ~ ${escapeRegExp(seed)}`
              : sql`${chunk.content} ~* ${escapeRegExp(seed)}`
          )
        )
      : undefined
  return or(
    and(eq(chunk.fragment, true), seedLike),
    and(eq(chunk.fragment, false), seedRegex, buildMatchExpression(chunk.content, pattern, true))
  )!
}

/** Bounded unordered probe avoids sorting all matching text for broad queries. */
export async function probeFileSearchCandidates(
  tx: DbTransaction,
  { owner, pattern, folderPredicate }: CandidateScope
): Promise<FileSearchCandidate[]> {
  const probe = tx
    .select({
      fileId: workspaceFiles.id,
      fileName: workspaceFiles.originalName,
      fileKey: workspaceFiles.key,
      ownerUserId: workspaceFiles.userId,
      contentUpdatedAt: workspaceFiles.contentUpdatedAt,
      buildId: workspaceFileSearchChunk.buildId,
      ordinal: workspaceFileSearchChunk.ordinal,
      lineStart: workspaceFileSearchChunk.lineStart,
      fragment: workspaceFileSearchChunk.fragment,
    })
    .from(workspaceFileSearchChunk)
    .innerJoin(
      workspaceFileSearchRevision,
      and(
        eq(workspaceFileSearchRevision.buildId, workspaceFileSearchChunk.buildId),
        fileSearchOwnerCondition(workspaceFileSearchRevision, owner),
        eq(workspaceFileSearchRevision.status, 'ready')
      )
    )
    .innerJoin(
      workspaceFiles,
      and(
        eq(workspaceFiles.id, workspaceFileSearchRevision.fileId),
        eq(workspaceFiles.contentUpdatedAt, workspaceFileSearchRevision.sourceContentUpdatedAt)
      )
    )
    .where(
      and(
        fileSearchOwnerCondition(workspaceFileSearchChunk, owner),
        searchableFileCondition(owner),
        currentFileSearchDependencies(workspaceFileSearchRevision.buildId, owner),
        isNull(workspaceFiles.deletedAt),
        folderPredicate,
        candidatePredicate(pattern)
      )
    )
    .limit(FILE_SEARCH_CANDIDATE_PROBE_SIZE + 1)
    .as('probe')
  const rows = await tx
    .select()
    .from(probe)
    .orderBy(asc(probe.fileName), asc(probe.fileId), asc(probe.lineStart), asc(probe.ordinal))
  return rows
}

/** A parameterized build scan preserves file order and can stop after one candidate page. */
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
  return rows
}
