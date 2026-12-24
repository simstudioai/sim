'use client'

import { canonicalJson } from '@sim/utils/object'
import { ApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import { executeSelectorContract } from '@/lib/api/contracts/selectors/execute'
import { localSelectorAttachments } from '@/lib/selectors/client/local'
import {
  MAX_SELECTOR_DETAIL_IDS,
  MAX_SELECTOR_OPTIONS,
  MAX_SELECTOR_PAGES,
} from '@/lib/selectors/limits'
import {
  getSelectorManifestEntry,
  type LocalSelectorKey,
  type SelectorKey,
} from '@/lib/selectors/manifest'
import type {
  SafeSelectorOption,
  SelectorContext,
  SelectorDetailOutcome,
  SelectorExecutionResult,
  SelectorRequest,
  SelectorScope,
} from '@/lib/selectors/types'

export interface ExecuteSelectorClientInput {
  selectorKey: SelectorKey
  scope?: SelectorScope
  context: SelectorContext
  request: SelectorRequest
  signal?: AbortSignal
}

export interface LoadedSelectorOptions {
  items: SafeSelectorOption[]
  truncated: boolean
}

/** How long a detail lookup waits for others issued alongside it to share one request. */
const DETAIL_BATCH_WINDOW_MS = 10
/**
 * Longest id a batch carries. A full batch of these plus the largest context stays inside the
 * route's body limit; a longer id is looked up on its own.
 */
const MAX_BATCHED_DETAIL_ID_LENGTH = 1_024

type DetailBatchTarget = Pick<ExecuteSelectorClientInput, 'selectorKey' | 'context'> & {
  scope: SelectorScope
}

interface DetailWaiter {
  readonly settled: boolean
  resolve(item: SafeSelectorOption | null): void
  reject(error: unknown): void
}

interface DetailBatch {
  target: DetailBatchTarget
  waiters: Map<string, DetailWaiter[]>
  unsettled: number
  timer: ReturnType<typeof setTimeout>
  controller?: AbortController
}

/**
 * Detail lookups waiting for their batch to be sent, grouped by everything their request shares.
 * The grouping key holds context values only for the batch window, never past the send.
 */
const pendingDetailBatches = new Map<string, DetailBatch>()

async function requestDetailOutcomes(
  target: DetailBatchTarget,
  ids: string[],
  signal: AbortSignal
): Promise<SelectorDetailOutcome[]> {
  // A lone id keeps the single-detail request, so it behaves exactly as before batching existed.
  const request =
    ids.length === 1 ? { kind: 'detail' as const, id: ids[0] } : { kind: 'details' as const, ids }
  const result = await requestJson(executeSelectorContract, {
    body: { ...target, request },
    signal,
  })
  if (result.kind === 'detail') return [{ id: ids[0], item: result.item }]
  if (result.kind === 'details') return result.results
  throw new Error('Selector returned an unexpected result')
}

/**
 * The error one failed id of a batch rejects with. A rate-limited id gets the same 429 a single
 * detail request answers, so the query client waits before retrying it.
 */
function detailFailure(status: 429 | undefined): Error {
  if (status !== 429) return new Error('Selector option unavailable')
  const error = 'Options temporarily unavailable'
  return new ApiClientError({ status, message: error, body: { error } })
}

async function sendDetailBatch(key: string, batch: DetailBatch) {
  clearTimeout(batch.timer)
  pendingDetailBatches.delete(key)
  const ids = [...batch.waiters]
    .filter(([, waiters]) => waiters.some((waiter) => !waiter.settled))
    .map(([id]) => id)
  if (ids.length === 0) return
  batch.controller = new AbortController()
  try {
    const outcomes = await requestDetailOutcomes(batch.target, ids, batch.controller.signal)
    for (const outcome of outcomes) {
      for (const waiter of batch.waiters.get(outcome.id) ?? []) {
        if ('item' in outcome) waiter.resolve(outcome.item)
        else waiter.reject(detailFailure(outcome.status))
      }
    }
  } catch (error) {
    for (const waiters of batch.waiters.values()) {
      for (const waiter of waiters) waiter.reject(error)
    }
  }
  for (const waiters of batch.waiters.values()) {
    for (const waiter of waiters) waiter.reject(new Error('Selector option unavailable'))
  }
}

function pendingDetailBatch(key: string, target: DetailBatchTarget): DetailBatch {
  const existing = pendingDetailBatches.get(key)
  if (existing) return existing
  const batch: DetailBatch = {
    target,
    waiters: new Map(),
    unsettled: 0,
    timer: setTimeout(() => void sendDetailBatch(key, batch), DETAIL_BATCH_WINDOW_MS),
  }
  pendingDetailBatches.set(key, batch)
  return batch
}

/**
 * Looks up one saved choice, sharing a request with every lookup for the same selector, scope,
 * and context issued within {@link DETAIL_BATCH_WINDOW_MS}. Lookups with different context never
 * share a request, so one credential's labels never answer another's. Aborting a lookup rejects
 * it at once; the shared request is cancelled only when every lookup in it has been aborted.
 */
function requestBatchedDetail(
  target: DetailBatchTarget,
  id: string,
  signal: AbortSignal | undefined
): Promise<SafeSelectorOption | null> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  const key = canonicalJson([target.selectorKey, target.scope, target.context])
  const batch = pendingDetailBatch(key, target)
  return new Promise((resolve, reject) => {
    let settled = false
    const settle = (finish: () => void) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      batch.unsettled -= 1
      finish()
    }
    const onAbort = () => {
      settle(() => reject(signal?.reason))
      if (batch.unsettled === 0) batch.controller?.abort()
    }
    const waiter: DetailWaiter = {
      get settled() {
        return settled
      },
      resolve: (item) => settle(() => resolve(item)),
      reject: (error) => settle(() => reject(error)),
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    batch.unsettled += 1
    const waiters = batch.waiters.get(id)
    if (waiters) waiters.push(waiter)
    else batch.waiters.set(id, [waiter])
    if (batch.waiters.size >= MAX_SELECTOR_DETAIL_IDS) void sendDetailBatch(key, batch)
  })
}

export async function executeSelectorRequest(
  input: ExecuteSelectorClientInput
): Promise<SelectorExecutionResult> {
  const manifest = getSelectorManifestEntry(input.selectorKey)
  if (manifest.classification === 'local') {
    if (input.request.kind !== 'list') return { kind: 'detail', item: null }
    return localSelectorAttachments[input.selectorKey as LocalSelectorKey]()
  }
  if (!input.scope) throw new Error('Selector scope is required')
  const target = { selectorKey: input.selectorKey, scope: input.scope, context: input.context }
  if (input.request.kind === 'detail' && input.request.id.length <= MAX_BATCHED_DETAIL_ID_LENGTH) {
    return {
      kind: 'detail',
      item: await requestBatchedDetail(target, input.request.id, input.signal),
    }
  }
  const result = await requestJson(executeSelectorContract, {
    body: { ...target, request: input.request },
    signal: input.signal,
  })
  if (result.kind === 'details') throw new Error('Selector returned an unexpected result')
  return result
}

export async function loadAllSelectorOptions(
  input: Omit<ExecuteSelectorClientInput, 'request'> & { search?: string }
): Promise<LoadedSelectorOptions> {
  const supportsSearch = getSelectorManifestEntry(input.selectorKey).supportsSearch
  const items: SafeSelectorOption[] = []
  const seen = new Set<string>()
  let providerTruncated = false
  let cursor: string | undefined
  for (let page = 0; page < MAX_SELECTOR_PAGES; page += 1) {
    const result = await executeSelectorRequest({
      ...input,
      request: {
        kind: 'list',
        ...(supportsSearch && input.search !== undefined ? { search: input.search } : {}),
        ...(cursor ? { cursor } : {}),
      },
    })
    if (result.kind !== 'list') throw new Error('Selector returned an unexpected detail result')
    providerTruncated ||= result.truncated === true
    for (const [index, item] of result.items.entries()) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
      if (items.length >= MAX_SELECTOR_OPTIONS) {
        const omittedUniqueOption = result.items
          .slice(index + 1)
          .some((candidate) => !seen.has(candidate.id))
        return {
          items,
          truncated: providerTruncated || omittedUniqueOption || result.nextCursor !== undefined,
        }
      }
    }
    cursor = result.nextCursor
    if (!cursor) return { items, truncated: providerTruncated }
  }
  return { items, truncated: providerTruncated || cursor !== undefined }
}
