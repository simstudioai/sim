import { type Principal, requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { WORKSPACE_SOURCE_REQUEST_MAX_BYTES } from '@sim/workspace-code/limits'
import type { NextRequest, NextResponse } from 'next/server'
import { booleanQueryFlagSchema } from '@/lib/api/contracts/primitives'
import { internalErrorResponse } from '@/lib/api/server/routes'
import type { BodyReservation, JsonErrorResponseDescriptor } from '@/lib/api/server/routes/types'
import type { ApplicationOperation, AuthorizingUseCase } from '@/lib/core/application'
import { v2Error } from '@/app/api/v2/lib/response'

/**
 * Source requests of one lane this server process runs at once. Plans have a lane of their own,
 * so a read-role caller asking for a status never takes a slot an apply needs, and the editor's
 * reads (Download as code) run in their own, so API and CLI gets and the editor never starve
 * each other. A table plan inside one slot may run a few workflow reads at once (`kinds/table`),
 * so the bound is per request, not per workflow load.
 */
const SOURCE_LANES = {
  read: { max: 4, noun: 'gets' },
  editor: { max: 4, noun: 'editor reads' },
  plan: { max: 4, noun: 'plans' },
  apply: { max: 4, noun: 'applies' },
} as const

type SourceLane = keyof typeof SOURCE_LANES

const runningSourceRequests: Record<SourceLane, number> = { read: 0, editor: 0, plan: 0, apply: 0 }

/** The wait a request refused for want of a slot is told to take. */
const SOURCE_BUSY_HEADERS = { 'Retry-After': '5' }

/** A source request refused because this process already runs as many as it may. */
class SourceSlotBusyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SourceSlotBusyError'
  }
}

/** Bytes of workspace source bodies each lane holds at once, reserved before they are read. */
const heldSourceBodyBytes: Record<SourceLane, number> = { read: 0, editor: 0, plan: 0, apply: 0 }

/**
 * Bytes of a lane's bodies each caller holds, by {@link bodyHolderOf}. A caller may hold one body
 * at the cap's worth in a lane (or several smaller ones), so no one caller, however many requests
 * it sends, holds room another needs.
 */
const heldSourceBodyBytesByHolder: Record<SourceLane, Map<string, number>> = {
  read: new Map(),
  editor: new Map(),
  plan: new Map(),
  apply: new Map(),
}

/**
 * The slowest a source body is read at before its reservation lapses, past a grace for the first
 * bytes: a cap-sized body has about four minutes, under the server's request timeout, and a body
 * that stalls releases its room instead of holding it until the socket times out.
 */
const SOURCE_BODY_MIN_BYTES_PER_SECOND = 256 * 1024
const SOURCE_BODY_READ_GRACE_MS = 30_000

/**
 * Who a body is held for: the workspace a key belongs to, or the person behind any other
 * credential. Throws for a principal with no person behind it, so no such caller shares one
 * holder with every other.
 */
function bodyHolderOf(principal: Principal): string {
  if (principal.kind === 'workspace_api_key') return `workspace:${principal.workspaceId}`
  // actorless-unsupported: the source routes admit only session, personal key, OAuth token, and workspace key callers; an actorless caller has no holder to bound its bodies by.
  return `user:${requirePrincipalSubjectUserId(principal)}`
}

/**
 * A route's `reserveBody` for a workspace source apply or plan, whose body is read outside the
 * proxy's 10 MiB buffer and before the use case takes a slot: room for the body in its lane
 * (`laneOf`, or the lane it picks for the request), as many bytes as the lane's slots hold bodies
 * at the cap, reserved before the body is read. A body reserves its declared length (Node never
 * delivers more than one declares), or the cap when it declares none. Refused with a `429` (see
 * {@link renderSourceSlotBusy}) when the lane's bodies already leave too little room, or the
 * caller already holds a cap's worth in the lane, so a burst cannot hold more bodies in memory
 * than the lane would ever run and one caller cannot hold every other caller's room. The body
 * must arrive by its deadline, which grows with its size, or it is refused and its room freed.
 */
export function reserveWorkspaceSourceBody(
  laneOf: SourceLane | ((request: NextRequest) => SourceLane)
): (args: { request: NextRequest; principal: Principal }) => BodyReservation {
  return ({ request, principal }) => {
    const lane = typeof laneOf === 'function' ? laneOf(request) : laneOf
    const declared = Number(request.headers.get('content-length') ?? Number.NaN)
    const bytes =
      Number.isSafeInteger(declared) && declared >= 0
        ? Math.min(declared, WORKSPACE_SOURCE_REQUEST_MAX_BYTES)
        : WORKSPACE_SOURCE_REQUEST_MAX_BYTES
    const budget = SOURCE_LANES[lane].max * WORKSPACE_SOURCE_REQUEST_MAX_BYTES
    const holders = heldSourceBodyBytesByHolder[lane]
    const holder = bodyHolderOf(principal)
    const heldByHolder = holders.get(holder) ?? 0
    if (heldByHolder + bytes > WORKSPACE_SOURCE_REQUEST_MAX_BYTES) {
      throw new SourceSlotBusyError(
        `You are already sending as many source ${SOURCE_LANES[lane].noun} as this server holds for one caller; retry once one finishes.`
      )
    }
    if (heldSourceBodyBytes[lane] + bytes > budget) {
      throw new SourceSlotBusyError(
        `This server is already reading as many source ${SOURCE_LANES[lane].noun} as it holds at once; retry shortly.`
      )
    }
    heldSourceBodyBytes[lane] += bytes
    holders.set(holder, heldByHolder + bytes)
    let released = false
    return {
      readDeadlineMs:
        SOURCE_BODY_READ_GRACE_MS + Math.ceil((bytes / SOURCE_BODY_MIN_BYTES_PER_SECOND) * 1000),
      release: () => {
        if (released) return
        released = true
        heldSourceBodyBytes[lane] -= bytes
        const remaining = (holders.get(holder) ?? 0) - bytes
        if (remaining > 0) holders.set(holder, remaining)
        else holders.delete(holder)
      },
    }
  }
}

/**
 * The lane of a request to a source apply route that also serves dry runs, read from its `dry`
 * query (or the deprecated `dryRun`) before the request is parsed: {@link applyOrDryRunLane}'s.
 */
export function applyOrDryRunRequestLane(request: NextRequest): SourceLane {
  const { searchParams } = request.nextUrl
  const dry = booleanQueryFlagSchema.safeParse(
    searchParams.get('dry') ?? searchParams.get('dryRun')
  )
  return applyOrDryRunLane({ dryRun: dry.data === true })
}

/**
 * `useCase`, run in one of its lane's slots (`laneOf`, or the lane it picks for the input): a get,
 * plan or apply (each holds a workflow's or a directory's worth of text, stored state and
 * canonical forms in memory) waits for nothing, and is refused with a `429` (see
 * {@link renderSourceSlotBusy}) when the process already runs {@link SOURCE_LANES}
 * of them, so a burst cannot run the process out of memory.
 */
export function withSourceSlot<O extends ApplicationOperation, I, R>(
  useCase: AuthorizingUseCase<O, I, R>,
  laneOf: SourceLane | ((input: I) => SourceLane)
): AuthorizingUseCase<O, I, R> {
  return {
    ...useCase,
    async execute(args) {
      const lane = typeof laneOf === 'function' ? laneOf(args.input) : laneOf
      if (runningSourceRequests[lane] >= SOURCE_LANES[lane].max) {
        throw new SourceSlotBusyError(
          `This server is already running ${SOURCE_LANES[lane].max} source ${SOURCE_LANES[lane].noun}; retry shortly.`
        )
      }
      runningSourceRequests[lane] += 1
      try {
        return await useCase.execute(args)
      } finally {
        runningSourceRequests[lane] -= 1
      }
    },
  }
}

/**
 * The lane of a source apply route that also serves dry runs: a dry run writes nothing and runs
 * what a plan runs, so it takes a plan slot and never one a real apply needs.
 */
export function applyOrDryRunLane(input: { dryRun?: boolean }): SourceLane {
  return input.dryRun ? 'plan' : 'apply'
}

/** A request {@link withSourceSlot} refused, as `429` with `Retry-After`; `null` for any other error. */
export function renderSourceSlotBusy(error: unknown): NextResponse | null {
  if (!(error instanceof SourceSlotBusyError)) return null
  return v2Error('RATE_LIMITED', error.message, { headers: SOURCE_BUSY_HEADERS })
}

/** {@link renderSourceSlotBusy} for an internal route. */
export function projectInternalSourceSlotBusy(error: unknown): JsonErrorResponseDescriptor | null {
  if (!(error instanceof SourceSlotBusyError)) return null
  return internalErrorResponse(429, { error: error.message }, SOURCE_BUSY_HEADERS)
}
