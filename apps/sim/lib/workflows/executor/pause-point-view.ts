/**
 * Pause-point shaping shared by `PauseResumeManager` and run-status reads. Kept apart from the
 * manager so reading a run's status does not load the executor and tool registry it resumes with.
 */
import { reviewerPauseResponse } from '@/lib/workflows/executor/pause-reviewer-response'
import { readableResumeReason } from '@/lib/workflows/executor/resume-policy'
import type { PausePoint } from '@/executor/types'
import { stripLoopDigest } from '@/executor/utils/subflow-node-id-codec'

export interface ResumeQueueEntrySummary {
  id: string
  pausedExecutionId: string
  parentExecutionId: string
  newExecutionId: string
  contextId: string
  resumeInput: unknown
  status: string
  queuedAt: string | null
  claimedAt: string | null
  completedAt: string | null
  failureReason: string | null
}

export interface PausePointWithQueue extends PausePoint {
  queuePosition?: number | null
  latestResumeEntry?: ResumeQueueEntrySummary | null
}

/**
 * The pause display fields of a point captured with scrubbing. A point persisted before
 * scrubbing existed stored its response unscrubbed, so it carries none of them.
 */
export function scrubbedPauseDisplay(
  point: Pick<PausePoint, 'displayScrubbed' | 'display' | 'inputFields'>
): Pick<PausePoint, 'displayScrubbed' | 'display' | 'inputFields'> {
  if (point.displayScrubbed !== true) return {}
  return {
    displayScrubbed: true,
    display: point.display ?? null,
    inputFields: point.inputFields ?? null,
  }
}

/** A pause point's block id without its loop-iteration digest, so every iteration maps to one block. */
export function normalizePauseBlockId(id?: string | null): string {
  if (!id) {
    return ''
  }

  const normalized = stripLoopDigest(id)

  return normalized || id
}

/**
 * Pause points as readers see them: each `response` is rebuilt by
 * {@link reviewerPauseResponse}, never the stored one a resume runs from.
 */
export function mapPausePoints(
  pausePoints: unknown,
  queuePositions?: Map<string, number | null>,
  latestEntries?: Map<string, ResumeQueueEntrySummary>
): PausePointWithQueue[] {
  const record = pausePoints as Record<string, PausePoint> | null
  if (!record) {
    return []
  }

  return Object.values(record).map((point: PausePoint) => {
    const queuePosition = queuePositions?.get(point.contextId ?? '') ?? null
    const latestEntry = latestEntries?.get(point.contextId ?? '')

    const blockId = normalizePauseBlockId(point.blockId ?? point.contextId)

    const resumeLinks = point.resumeLinks
      ? {
          ...point.resumeLinks,
          uiUrl:
            typeof point.resumeLinks.uiUrl === 'string'
              ? point.resumeLinks.uiUrl.split('?')[0]
              : point.resumeLinks.uiUrl,
        }
      : undefined

    return {
      contextId: point.contextId,
      blockId,
      blockName: typeof point.blockName === 'string' ? point.blockName : undefined,
      response: reviewerPauseResponse(point),
      registeredAt: point.registeredAt,
      resumeStatus: point.resumeStatus || 'paused',
      automaticResumeWaitingReason:
        readableResumeReason(
          point.automaticResumeWaitingReason,
          point.automaticResumeWaitingMessage
        ) ?? undefined,
      snapshotReady: Boolean(point.snapshotReady),
      parallelScope: point.parallelScope,
      loopScope: point.loopScope,
      resumeLinks,
      pauseKind: point.pauseKind ?? 'human',
      resumeAt: point.resumeAt,
      ...scrubbedPauseDisplay(point),
      queuePosition,
      latestResumeEntry: latestEntry ?? null,
    }
  })
}

/** Each pause context's 1-based position among pending resumes, oldest queued first. */
export function computeQueuePositions(
  queueEntries: Pick<ResumeQueueEntrySummary, 'contextId' | 'status' | 'queuedAt'>[]
): Map<string, number | null> {
  const pendingEntries = queueEntries
    .filter((entry) => entry.status === 'pending')
    .sort((a, b) => {
      const aTime = a.queuedAt ? Date.parse(a.queuedAt) : 0
      const bTime = b.queuedAt ? Date.parse(b.queuedAt) : 0
      return aTime - bTime
    })

  const positions = new Map<string, number | null>()
  pendingEntries.forEach((entry, index) => {
    if (!positions.has(entry.contextId)) {
      positions.set(entry.contextId, index + 1)
    }
  })

  return positions
}
