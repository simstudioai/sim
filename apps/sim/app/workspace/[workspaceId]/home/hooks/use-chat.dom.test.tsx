/**
 * @vitest-environment jsdom
 *
 * Regression tests for the remount send loss: a send started on a fresh chat
 * surface was silently dropped when the hook's unmount cleanup ran mid-flight
 * and aborted the POST. Two things run that cleanup while an auto-send is still
 * in flight — the chat route's `key={chatId}` remount when the user switches
 * chats, and StrictMode's dev double-mount — and because
 * `MothershipHandoffStorage` consumes atomically, the replacement mount finds
 * nothing left to retry.
 *
 * (A Suspense hide/reveal does NOT cause this: React 19 disappears layout
 * effects only, so this passive cleanup never runs for it.)
 *
 * Recovery hands the message to the next surface carrying the original
 * `userMessageId`. Reusing that id is what makes the retry safe: the server
 * deduplicates it against the first attempt rather than opening a second chat
 * and billing a second turn, so the client never has to guess whether the
 * request it aborted was accepted.
 */

import { act as reactAct, type ReactNode, StrictMode, useEffect, useState } from 'react'
import { flushMacrotask } from '@sim/testing/helpers/async'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import { libDesktopMock, libDesktopMockFns } from '@sim/testing/mocks/lib-desktop.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { sleep } from '@sim/utils/helpers'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockRequestJson,
  mockSteer,
  mockSteerDisposition,
  mockExecuteWorkflow,
  mockExecuteBrowserToolOnClient,
  mockExecuteLocalFilesystemTool,
} = vi.hoisted(() => ({
  mockExecuteBrowserToolOnClient: vi.fn(),
  mockExecuteLocalFilesystemTool: vi.fn(),
  mockRequestJson: vi.fn(),
  mockSteer: vi.fn(),
  mockSteerDisposition: vi.fn(),
  mockExecuteWorkflow:
    vi.fn<
      (options: {
        workflowId?: string
        executionId?: string
        abortSignal?: AbortSignal
      }) => Promise<{ success: boolean }>
    >(),
}))

vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/lib/desktop', () => libDesktopMock)
vi.mock('@/lib/mothership/tools/client/local-filesystem', () => ({
  executeLocalFilesystemTool: mockExecuteLocalFilesystemTool,
}))
vi.mock('@/lib/mothership/tools/client/browser-tool-execution', () => ({
  executeBrowserToolOnClient: mockExecuteBrowserToolOnClient,
}))
vi.mock('@/lib/auth/client', () => authClientMock)
vi.unmock('@/stores/execution/store')
vi.unmock('@/stores/terminal')
vi.unmock('@/stores/terminal/console/store')
vi.mock('@/app/workspace/[workspaceId]/w/[workflowId]/utils/workflow-execution', () => ({
  executeWorkflowWithFullLogging: mockExecuteWorkflow,
}))

vi.mock('@/lib/api/client/request', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/client/request')>()
  return {
    ...actual,
    requestJson<C extends AnyApiRouteContract>(contract: C, input: ApiClientRequest<C>) {
      if (contract.path === '/api/copilot/chat/steer') return mockSteer(input.body)
      if (contract.path === '/api/copilot/chat/steer/disposition') {
        return mockSteerDisposition(input.body)
      }
      return contract.path === '/api/mothership/chat/abort'
        ? actual.requestJson(contract, input)
        : mockRequestJson(contract, input)
    },
  }
})

import { ToastProvider } from '@sim/emcn'
import { ApiClientError } from '@/lib/api/client/errors'
import type { ApiClientRequest } from '@/lib/api/client/request'
import type { AnyApiRouteContract } from '@/lib/api/contracts'
import type {
  MothershipChatAbortBody,
  MothershipChatStopBody,
} from '@/lib/api/contracts/mothership-chats'
import {
  resetDeploymentShape,
  resolveDeploymentShape,
  seedDeploymentShape,
} from '@/lib/core/config/deployment-shape'
import { MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import { MOTHERSHIP_STREAM_REPLAY_HEADER } from '@/lib/mothership/constants'
import {
  MothershipStreamV1CompletionStatus,
  type MothershipStreamV1EventEnvelope,
} from '@/lib/mothership/generated/mothership-stream-v1'
import type { PersistedStreamEventEnvelope } from '@/lib/mothership/request/session/contract'
import {
  getChatResourceSelectionId,
  type MothershipResource,
} from '@/lib/mothership/resources/types'
import { ChatSurfaceProvider } from '@/app/workspace/[workspaceId]/home/components/chat-surface-context'
import { collectCitedMessageSources } from '@/app/workspace/[workspaceId]/home/components/message-content/message-sources'
import { EffortSelector } from '@/app/workspace/[workspaceId]/home/components/user-input/components/effort-selector'
import {
  readQueuedSendHandoffState,
  writeQueuedSendHandoffState,
} from '@/app/workspace/[workspaceId]/home/hooks/send-handoff'
import { useChat } from '@/app/workspace/[workspaceId]/home/hooks/use-chat'
import { type MothershipChatHistory, mothershipChatKeys } from '@/hooks/queries/mothership-chats'
import { handleMothershipChatStatusEvent } from '@/hooks/use-mothership-chat-events'
import { useExecutionStore } from '@/stores/execution/store'
import { useMothershipEffortStore } from '@/stores/mothership-effort/store'
import { useMothershipQueueStore } from '@/stores/mothership-queue/store'

/** Captured before any test fakes timers, so the act budget below runs in real time. */
const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout
/** Well under the 10s test timeout: the scope must end before the runner abandons the test. */
const ACT_BUDGET_MS = 6_000

/**
 * React's `act`, with async callbacks bounded. A callback that never settles (a
 * regressed send stuck reconnecting) used to run into the test timeout while
 * still inside React's act scope, and the renders of every later test queued
 * behind it ("Hook result is not ready"). Failing the act after a budget ends
 * the scope, so one regression is one red test. Sync callbacks stay synchronous.
 */
function act(callback: () => unknown): Promise<void> {
  return reactAct((): undefined | Promise<void> => {
    const result = callback()
    if (!(result instanceof Promise)) return undefined
    let budget: ReturnType<typeof setTimeout> | undefined
    const budgetSpent = new Promise<never>((_, reject) => {
      budget = realSetTimeout(
        () => reject(new Error(`act callback still pending after ${ACT_BUDGET_MS}ms`)),
        ACT_BUDGET_MS
      )
    })
    return Promise.race([result.then(() => undefined), budgetSpent]).finally(() =>
      realClearTimeout(budget)
    )
  })
}

authClientMockFns.mockUseSession.mockImplementation(() => ({
  data: { user: { id: 'test-viewer' } },
}))

const mockUsePathname = nextNavigationMockFns.mockUsePathname
mockUsePathname.mockReturnValue('/workspace/ws-1/home')

const DEDUPED_CHAT_ID = 'chat-the-first-attempt-opened'
const TRACEPARENT = '00-11111111111111111111111111111111-2222222222222222-01'

interface NetworkState {
  /**
   * How the chat POST behaves:
   * - `hang` — accepted but never answered, the window the cleanup abort lands in
   * - `accept` — a normal streaming response
   * - `deduped` — the 409 the server returns for an already-claimed send
   */
  postBehavior:
    'hang' | 'accept' | 'deduped' | 'tool' | 'task' | 'input_applied' | 'input_applied_refusal'
  /** The open stream of the latest `task` turn, for a test to add frames to. */
  liveStream?: { streamId: string; controller: ReadableStreamDefaultController<Uint8Array> }
  postBodies: Array<{ message: string; userMessageId?: string; chatId?: string; effort?: string }>
  pendingAdmissions: Map<string, () => void>
  abortSettlements: boolean[]
  abortBodies: MothershipChatAbortBody[]
  stopBodies: MothershipChatStopBody[]
  toolInputPadding?: string
  abortTraceparents: Array<string | null>
}

const state: NetworkState = {
  postBehavior: 'hang',
  postBodies: [],
  pendingAdmissions: new Map(),
  abortSettlements: [],
  abortBodies: [],
  stopBodies: [],
  abortTraceparents: [],
}

/** An SSE response whose stream ends immediately without a terminal event. */
function emptySseResponse(): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

async function fetchStub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input)

  if (url.includes('/api/mothership/chat/abort')) {
    const body: MothershipChatAbortBody = JSON.parse(String(init?.body))
    state.abortBodies.push(body)
    if (body.streamId) state.pendingAdmissions.get(body.streamId)?.()
    state.abortTraceparents.push(new Headers(init?.headers).get('traceparent'))
    return Response.json({ aborted: true, settled: state.abortSettlements.shift() ?? true })
  }
  if (url.includes('/api/mothership/chat/stop')) {
    state.stopBodies.push(JSON.parse(String(init?.body)))
    return Response.json({ success: true })
  }
  if (url.includes('/api/copilot/confirm')) return Response.json({ success: true })

  /* Stream replay, used by the reconnect a deduplicated send falls into.
     `complete` is the terminal status the hook recognises — anything else and
     reconnect polls forever. */
  if (url.includes('/api/mothership/chat/stream')) {
    return new Response(JSON.stringify({ success: true, events: [], status: 'complete' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  if (url.includes('/api/mothership/chat') && init?.method === 'POST') {
    state.postBodies.push(JSON.parse(String(init.body)))
    const sent = state.postBodies.at(-1)
    const admissionHeaders = {
      'Content-Type': 'text/event-stream',
      'x-mothership-chat-id': sent?.chatId ?? DEDUPED_CHAT_ID,
    }
    if (state.postBehavior === 'deduped') {
      return new Response(
        JSON.stringify({
          error: 'This message was already sent.',
          activeStreamId: state.postBodies.at(-1)?.userMessageId,
          chatId: DEDUPED_CHAT_ID,
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      )
    }
    if (state.postBehavior === 'accept') return emptySseResponse()
    if (state.postBehavior === 'task') {
      const streamId = state.postBodies.at(-1)?.userMessageId
      if (!streamId) throw new Error('Missing request identity')
      const event: MothershipStreamV1EventEnvelope = {
        v: 1,
        seq: 1,
        ts: new Date().toISOString(),
        type: 'run',
        stream: { streamId },
        payload: {
          kind: 'task_armed',
          taskId: 'watch-1',
          taskKind: 'workflow_run',
          target: { workflowId: 'workflow-1', executionId: 'watched-execution' },
          note: 'Check the completed invoice run',
        },
      }
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            state.liveStream = { streamId, controller }
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
          },
        }),
        { status: 200, headers: admissionHeaders }
      )
    }
    if (state.postBehavior === 'input_applied_refusal') {
      /** Sim's admission refusing a turn under an applied steer's id, before any stream. */
      return Response.json(
        {
          error: 'This message was already included in the response it steered',
          code: 'input_applied',
        },
        { status: 409 }
      )
    }
    if (state.postBehavior === 'input_applied') {
      const streamId = state.postBodies.at(-1)?.userMessageId
      if (!streamId) throw new Error('Missing request identity')
      /** What turn admission streams for a turn whose id a run already applied as a steer. */
      const frames: MothershipStreamV1EventEnvelope[] = [
        {
          v: 1,
          seq: 1,
          ts: new Date().toISOString(),
          type: 'error',
          stream: { streamId },
          payload: {
            message: 'This message was already included in the response it steered.',
            code: 'input_applied',
          },
        },
        {
          v: 1,
          seq: 2,
          ts: new Date().toISOString(),
          type: 'complete',
          stream: { streamId },
          payload: { status: MothershipStreamV1CompletionStatus.error },
        },
      ]
      return new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(''), {
        status: 200,
        headers: admissionHeaders,
      })
    }
    if (state.postBehavior === 'tool') {
      const streamId = state.postBodies.at(-1)?.userMessageId
      if (!streamId) throw new Error('Missing request identity')
      const event: MothershipStreamV1EventEnvelope = {
        v: 1,
        seq: 1,
        ts: new Date().toISOString(),
        type: 'tool',
        stream: { streamId },
        payload: {
          phase: 'call',
          executor: state.toolInputPadding ? 'go' : 'client',
          mode: state.toolInputPadding ? 'sync' : 'async',
          toolName: state.toolInputPadding ? 'run_code' : 'run_workflow',
          toolCallId: 'this-chat-tool',
          arguments: {
            workflowId: 'this-chat-workflow',
            ...(state.toolInputPadding ? { padding: state.toolInputPadding } : {}),
          },
        },
      }
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
          },
        }),
        { status: 200, headers: { ...admissionHeaders, traceparent: TRACEPARENT } }
      )
    }
    return new Promise<Response>((resolve, reject) => {
      if (sent?.userMessageId) {
        const admit = () => resolve(new Response(null, { status: 200, headers: admissionHeaders }))
        state.pendingAdmissions.set(sent.userMessageId, admit)
        if (state.abortBodies.some((body) => body.streamId === sent.userMessageId)) admit()
      }
      const signal = init?.signal
      if (!signal) return
      // Real fetch rejects with the RAW abort reason (a string here), not an
      // AbortError — the regression this suite guards depends on that shape.
      if (signal.aborted) {
        reject(signal.reason)
        return
      }
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  }

  return new Response(JSON.stringify({ error: 'not found' }), { status: 404 })
}

const mountedRoots: Root[] = []
let queryClient: QueryClient

function renderUseChat(
  owner: string | { organizationId: string } = 'ws-1',
  requestMode?: 'agent' | 'assistant'
): {
  getResult: () => ReturnType<typeof useChat>
  unmount: () => void
  selectMode: (mode: 'agent' | 'assistant') => void
} {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement('div')
  const root = createRoot(container)
  mountedRoots.push(root)
  let result: ReturnType<typeof useChat> | undefined

  function Probe() {
    result = useChat(owner, undefined, { requestMode })
    return null
  }

  act(() => {
    root.render(
      <ToastProvider>
        <QueryClientProvider client={queryClient}>{(<Probe />) as ReactNode}</QueryClientProvider>
      </ToastProvider>
    )
  })

  return {
    getResult: () => {
      if (result === undefined) throw new Error('Hook result is not ready')
      return result
    },
    unmount: () => act(() => root.unmount()),
    selectMode: (mode) => {
      requestMode = mode
      act(() =>
        root.render(
          <ToastProvider>
            <QueryClientProvider client={queryClient}>
              <Probe />
            </QueryClientProvider>
          </ToastProvider>
        )
      )
    },
  }
}

/**
 * As `renderUseChat`, but bound to an existing chat rather than chatless. The
 * pathname has to match: the hook resets a chat-bound surface back to a fresh
 * pending key when it finds itself on the home route.
 */
function renderUseChatInChat(
  chatId: string,
  history?: MothershipChatHistory,
  sharedQueryClient: QueryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
  selectedResourceId?: string,
  requestMode?: 'agent' | 'assistant'
): {
  getResult: () => ReturnType<typeof useChat>
  unmount: () => void
  navigate: (nextChatId: string, nextHistory: MothershipChatHistory) => void
} {
  mockUsePathname.mockReturnValue(`/workspace/ws-1/chat/${chatId}`)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  queryClient = sharedQueryClient
  if (history) queryClient.setQueryData(mothershipChatKeys.detail(chatId), history)
  const container = document.createElement('div')
  const root = createRoot(container)
  mountedRoots.push(root)
  let result: ReturnType<typeof useChat> | undefined

  function Probe() {
    const activeResourceState = useState<string | null>(selectedResourceId ?? null)
    result = useChat('ws-1', chatId, {
      ...(selectedResourceId ? { activeResourceState } : {}),
      ...(requestMode ? { requestMode } : {}),
    })
    return null
  }

  act(() => {
    root.render(
      <ToastProvider>
        <QueryClientProvider client={queryClient}>{(<Probe />) as ReactNode}</QueryClientProvider>
      </ToastProvider>
    )
  })

  return {
    getResult: () => {
      if (result === undefined) throw new Error('Hook result is not ready')
      return result
    },
    unmount: () => act(() => root.unmount()),
    navigate: (nextChatId, nextHistory) => {
      chatId = nextChatId
      mockUsePathname.mockReturnValue(`/workspace/ws-1/chat/${chatId}`)
      queryClient.setQueryData(mothershipChatKeys.detail(chatId), nextHistory)
      act(() =>
        root.render(
          <ToastProvider>
            <QueryClientProvider client={queryClient}>
              <Probe />
            </QueryClientProvider>
          </ToastProvider>
        )
      )
    },
  }
}

/**
 * Mounts a surface shaped like `home.tsx`: it drives `useChat` AND registers the
 * `mothership-send-message` listener that claims the event with
 * `preventDefault`. Unmounting it exercises whether the departing surface's own
 * still-attached listener can claim the recovery event its teardown emitted,
 * which would suppress the storage fallback and strand the message.
 */
function renderHomeLikeSurface(): {
  getResult: () => ReturnType<typeof useChat>
  claimedByOwnListener: () => number
  unmount: () => void
} {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement('div')
  const root = createRoot(container)
  mountedRoots.push(root)
  let result: ReturnType<typeof useChat> | undefined
  let claims = 0

  function HomeLike() {
    const chat = useChat('ws-1', undefined)
    result = chat
    const { sendMessage } = chat
    // Mirrors home.tsx — declared AFTER useChat, so on unmount React runs
    // useChat's cleanup (which aborts) before this removeEventListener.
    useEffect(() => {
      const handler = (e: Event) => {
        const detail = (e as CustomEvent<{ message?: string; resumeUserMessageId?: string }>).detail
        if (!detail?.message) return
        claims++
        e.preventDefault()
        sendMessage(detail.message, undefined, undefined, {
          ...(detail.resumeUserMessageId
            ? { resumeUserMessageId: detail.resumeUserMessageId }
            : {}),
        })
      }
      window.addEventListener('mothership-send-message', handler)
      return () => window.removeEventListener('mothership-send-message', handler)
    }, [sendMessage])
    return null
  }

  act(() => {
    root.render(
      <ToastProvider>
        <QueryClientProvider client={queryClient}>
          {(<HomeLike />) as ReactNode}
        </QueryClientProvider>
      </ToastProvider>
    )
  })

  return {
    getResult: () => {
      if (result === undefined) throw new Error('Hook result is not ready')
      return result
    },
    claimedByOwnListener: () => claims,
    unmount: () => act(() => root.unmount()),
  }
}

/** Holds the chat POST of the first send until the test settles it. */
function holdFirstSend(): PromiseWithResolvers<Response> {
  const post = Promise.withResolvers<Response>()
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
      return fetchStub(input, init)
    }
    state.postBodies.push(JSON.parse(String(init.body)))
    return post.promise
  })
  return post
}

/**
 * Mounts a chatless surface shaped like `home.tsx`, with real composers: the empty-state one
 * swaps for the chat view's once messages show, and the chat view's names the resolved chat.
 */
function renderComposerSwap(): {
  container: HTMLElement
  getResult: () => ReturnType<typeof useChat>
  shownEffort: () => string | null | undefined
  visit: (pathname: string) => void
} {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  useMothershipEffortStore.getState().reset()
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement('div')
  const root = createRoot(container)
  mountedRoots.push(root)
  let result: ReturnType<typeof useChat> | undefined

  function HomeLike() {
    result = useChat('ws-1', undefined)
    return result.messages.length > 0 ? (
      <section key='chat'>
        <ChatSurfaceProvider chatId={result.resolvedChatId}>
          <EffortSelector />
        </ChatSurfaceProvider>
      </section>
    ) : (
      <main key='empty'>
        <EffortSelector />
      </main>
    )
  }

  const render = () =>
    act(() => {
      root.render(
        <ToastProvider>
          <QueryClientProvider client={queryClient}>
            <HomeLike />
          </QueryClientProvider>
        </ToastProvider>
      )
    })
  render()

  return {
    container,
    getResult: () => {
      if (result === undefined) throw new Error('Hook result is not ready')
      return result
    },
    shownEffort: () =>
      container
        .querySelector('[aria-label$=" reasoning effort"]')
        ?.getAttribute('aria-label')
        ?.replace(/ reasoning effort$/, ''),
    visit: (pathname) => {
      mockUsePathname.mockReturnValue(pathname)
      render()
    },
  }
}

/**
 * Mounts the hook under StrictMode with a handoff already in storage, mirroring
 * `home.tsx`'s consume-and-auto-send effect. This is the production-shaped
 * failure: the dev double-mount runs the passive cleanup between the two
 * mounts, aborting the in-flight POST, and `consume` has already cleared the
 * entry so the second mount has nothing to replay.
 */
function renderStrictModeHandoffConsumer(): void {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement('div')
  const root = createRoot(container)
  mountedRoots.push(root)

  function Probe() {
    const { sendMessage } = useChat('ws-1', undefined)
    useEffect(() => {
      const handoff = MothershipHandoffStorage.consume('ws-1')
      if (!handoff?.message) return
      sendMessage(handoff.message, handoff.fileAttachments, handoff.contexts, {
        ...(handoff.resumeUserMessageId
          ? { resumeUserMessageId: handoff.resumeUserMessageId }
          : {}),
      })
    }, [sendMessage])
    return null
  }

  act(() => {
    root.render(
      <StrictMode>
        <ToastProvider>
          <QueryClientProvider client={queryClient}>{(<Probe />) as ReactNode}</QueryClientProvider>
        </ToastProvider>
      </StrictMode>
    )
  })
}

/** Every queued message across all chat keys, flattened. */
function allQueuedMessages() {
  return Object.values(useMothershipQueueStore.getState().queues).flat()
}

async function waitFor(predicate: () => boolean, budgetMs = 2000): Promise<void> {
  const deadline = Date.now() + budgetMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await act(async () => {
      await sleep(10)
    })
  }
}

describe('useChat remount send recovery', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchStub)
    mockUsePathname.mockReturnValue('/workspace/ws-1/home')
    state.postBehavior = 'hang'
    state.postBodies = []
    state.pendingAdmissions.clear()
    state.abortSettlements = []
    state.abortBodies = []
    state.toolInputPadding = undefined
    state.stopBodies = []
    state.abortTraceparents = []
    mockRequestJson.mockResolvedValue({ chats: [] })
    /** Send now falls back to stopping the turn unless a test lets the steer in. */
    mockSteer.mockReset()
    mockSteer.mockRejectedValue(
      new ApiClientError({ status: 503, message: 'not sent', body: null })
    )
    mockSteerDisposition.mockReset()
    mockSteerDisposition.mockImplementation(async (body: { steeringId: string }) => ({
      steeringId: body.steeringId,
      status: 'not_applied',
    }))
    useMothershipQueueStore.setState({ queues: {}, editing: {}, cleared: {} })
    useExecutionStore.setState({ workflowExecutions: new Map() })
    window.sessionStorage.clear()
    window.localStorage.clear()
  })

  afterEach(() => {
    for (const root of mountedRoots.splice(0)) {
      act(() => root.unmount())
    }
    queryClient?.clear()
    resetDeploymentShape()
  })

  it.each([false, true])(
    'keeps Search citations in the answer without replacing user panels (existing search: %s)',
    async (hasSearchPanel) => {
      const shape = resolveDeploymentShape()
      seedDeploymentShape({
        ...shape,
        features: shape.features,
      })
      const history: MothershipChatHistory = {
        id: 'chat-cited-search',
        title: 'Search',
        messages: [],
        activeStreamId: null,
        resources: hasSearchPanel
          ? [
              {
                type: 'search',
                id: 'search:workspace:ws-1',
                title: 'Search results',
                workspaceId: 'ws-1',
                search: { query: 'policy', scope: { kind: 'workspace', workspaceId: 'ws-1' } },
              },
              {
                type: 'sources',
                id: 'cited-sources',
                title: 'Sources',
                sources: { messageId: 'previous-answer' },
              },
            ]
          : [],
      }
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
          return fetchStub(input, init)
        }
        const sent = JSON.parse(String(init.body))
        const envelope = { v: 1 as const, ts: '', stream: { streamId: sent.userMessageId } }
        const events: MothershipStreamV1EventEnvelope[] = [
          {
            ...envelope,
            seq: 1,
            type: 'tool',
            payload: {
              phase: 'call',
              executor: 'go',
              mode: 'sync',
              toolName: 'search_workspace',
              toolCallId: 'search-policy',
              arguments: { query: 'policy' },
            },
          },
          {
            ...envelope,
            seq: 2,
            type: 'tool',
            payload: {
              phase: 'result',
              toolName: 'search_workspace',
              toolCallId: 'search-policy',
              success: true,
              output: {
                results: [
                  {
                    citationId: 'policy',
                    citationUrl: 'https://example.com/policy',
                    documentName: 'Policy',
                    content: 'Policy evidence',
                  },
                ],
              },
            },
          },
          {
            ...envelope,
            seq: 3,
            type: 'text',
            payload: {
              channel: 'assistant',
              text: 'Here is the policy. <source>{"id":"policy"}</source>',
            },
          },
          {
            ...envelope,
            seq: 4,
            type: 'resource',
            payload: {
              op: 'upsert',
              resource: {
                type: 'search',
                id: 'search:workspace:ws-1',
                title: 'Search results',
                workspaceId: 'ws-1',
                search: { query: 'policy', scope: { kind: 'workspace', workspaceId: 'ws-1' } },
              },
            },
          },
          { ...envelope, seq: 5, type: 'complete', payload: { status: 'complete' } },
        ]
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
          headers: { 'Content-Type': 'text/event-stream', 'x-mothership-chat-id': history.id },
        })
      })
      const selectedId = history.resources[0]
        ? getChatResourceSelectionId(history.resources[0])
        : undefined
      const { getResult } = renderUseChatInChat(
        history.id,
        history,
        undefined,
        selectedId,
        'assistant'
      )
      expect(getResult().resources).toEqual(history.resources)
      await act(async () => {
        await getResult().sendMessage('Find the policy')
      })
      const answer = getResult().messages.find((message) => message.role === 'assistant')
      const sources = collectCitedMessageSources(answer?.contentBlocks ?? [], answer?.content ?? '')
      expect(sources.map((source) => source.url)).toEqual(['https://example.com/policy'])
      expect(getResult().resources).toEqual(history.resources)
      expect(getResult().activeResourceId).toBe(selectedId ?? null)
      expect(getResult().isSending).toBe(false)
    }
  )

  describe('a tab the server removed while the client was still adding it', () => {
    const chat: MothershipChatHistory = {
      id: 'chat-removed-file',
      title: 'Files',
      messages: [],
      activeStreamId: null,
      resources: [],
    }

    /**
     * Streams a turn that opens a file tab without an effect (the client
     * persists it), then the server's own removal of that file as an effect.
     * Later turns only complete. The removal is held until `addSent` resolves,
     * so the client's own write for the add has started by then. Returns each
     * send's resource attachments.
     */
    function streamAddThenServerRemoval(addSent: Promise<void>): unknown[] {
      const sentAttachments: unknown[] = []
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
          return fetchStub(input, init)
        }
        const sent = JSON.parse(String(init.body))
        sentAttachments.push(sent.resourceAttachments)
        const envelope = { v: 1 as const, ts: '', stream: { streamId: sent.userMessageId } }
        const file = { type: 'file' as const, id: 'deleted-file', title: 'report.csv' }
        const complete: PersistedStreamEventEnvelope = {
          ...envelope,
          seq: 3,
          type: 'complete',
          payload: { status: 'complete' },
        }
        const events: PersistedStreamEventEnvelope[] =
          sentAttachments.length === 1
            ? [
                {
                  ...envelope,
                  seq: 1,
                  type: 'resource',
                  payload: { op: 'upsert', resource: file },
                },
                {
                  ...envelope,
                  seq: 2,
                  type: 'resource',
                  payload: { op: 'remove', resource: file, effectId: 'remove-deleted-file' },
                },
                complete,
              ]
            : [complete]
        const encoder = new TextEncoder()
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            const [first, ...rest] = events
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(first)}\n\n`))
            if (rest.length > 0) {
              await addSent
              // One macrotask lets a write that already failed settle in the queue.
              await sleep(0)
            }
            for (const event of rest) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
            }
            controller.close()
          },
        })
        return new Response(body, {
          headers: { 'Content-Type': 'text/event-stream', 'x-mothership-chat-id': chat.id },
        })
      })
      return sentAttachments
    }

    /**
     * Resource writes the hook sent, as `METHOD id`, and a promise that
     * resolves once the first add has been sent.
     */
    function recordResourceWrites(persist: () => Promise<unknown>): {
      writes: string[]
      addSent: Promise<void>
    } {
      const writes: string[] = []
      const addSent = createDeferred<void>()
      mockRequestJson.mockImplementation(async (contract: AnyApiRouteContract, input) => {
        if (contract.path !== '/api/mothership/chat/resources') return { chats: [] }
        const { body } = input as { body: { resource?: { id: string }; resourceId?: string } }
        writes.push(`${contract.method} ${body.resource?.id ?? body.resourceId}`)
        if (contract.method !== 'POST') return { resources: [] }
        addSent.resolve()
        return persist()
      })
      return { writes, addSent: addSent.promise }
    }

    it('drops a failed add without re-posting it or deleting server-side', async () => {
      const { writes, addSent } = recordResourceWrites(async () => {
        throw new Error('Persist failed')
      })
      const sentAttachments = streamAddThenServerRemoval(addSent)
      const { getResult } = renderUseChatInChat(chat.id, chat)

      await act(async () => {
        await getResult().sendMessage('Export the report, then delete it')
      })
      const writesBeforeRemoval = [...writes]
      await act(async () => {
        queryClient.setQueryData(mothershipChatKeys.detail(chat.id), { ...chat })
        await sleep(0)
      })
      await act(async () => {
        await getResult().sendMessage('What is open?')
      })

      expect(writesBeforeRemoval).not.toContain('DELETE deleted-file')
      expect(writes).toEqual(writesBeforeRemoval)
      expect(getResult().resources.map((resource) => resource.id)).not.toContain('deleted-file')
      expect(JSON.stringify(sentAttachments.at(-1) ?? [])).not.toContain('deleted-file')
    })

    it('drops a failed add when the removal arrives in a reconnect replay', async () => {
      const { writes } = recordResourceWrites(async () => {
        throw new Error('Persist failed')
      })
      const file = { type: 'file' as const, id: 'deleted-file', title: 'report.csv' }
      const sentAttachments: unknown[] = []
      let streamId = ''
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/api/mothership/chat/stream')) {
          const removal: PersistedStreamEventEnvelope = {
            v: 1,
            ts: '',
            stream: { streamId },
            seq: 2,
            type: 'resource',
            payload: { op: 'remove', resource: file, effectId: 'remove-deleted-file' },
          }
          const opened: PersistedStreamEventEnvelope = {
            ...removal,
            seq: 1,
            payload: { op: 'upsert', resource: file },
          }
          return Response.json({
            success: true,
            events: [opened, removal].map((event) => ({ eventId: event.seq, streamId, event })),
            status: 'complete',
          })
        }
        if (url !== '/api/mothership/chat' || init?.method !== 'POST') {
          return fetchStub(input, init)
        }
        const sent = JSON.parse(String(init.body))
        sentAttachments.push(sent.resourceAttachments)
        streamId = sent.userMessageId
        const envelope = { v: 1 as const, ts: '', stream: { streamId } }
        const events: PersistedStreamEventEnvelope[] =
          sentAttachments.length === 1
            ? [{ ...envelope, seq: 1, type: 'resource', payload: { op: 'upsert', resource: file } }]
            : [{ ...envelope, seq: 1, type: 'complete', payload: { status: 'complete' } }]
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
          headers: { 'Content-Type': 'text/event-stream', 'x-mothership-chat-id': chat.id },
        })
      })
      const { getResult } = renderUseChatInChat(chat.id, chat)

      await act(async () => {
        await getResult().sendMessage('Export the report, then delete it')
      })
      await waitFor(() => !getResult().isSending)
      const writesBeforeRemoval = [...writes]
      await act(async () => {
        queryClient.setQueryData(mothershipChatKeys.detail(chat.id), { ...chat })
        await sleep(0)
      })
      await act(async () => {
        await getResult().sendMessage('What is open?')
      })

      expect(writes).toEqual(writesBeforeRemoval)
      expect(getResult().resources.map((resource) => resource.id)).not.toContain('deleted-file')
      expect(JSON.stringify(sentAttachments.at(-1) ?? [])).not.toContain('deleted-file')
    })
  })

  describe('closing a file tab', () => {
    const projectFile: MothershipResource = {
      type: 'file',
      id: 'shared-file',
      title: 'brief.md',
      owner: { entityType: 'project', entityId: 'project-1' },
    }
    const workspaceFile: MothershipResource = {
      type: 'file',
      id: 'shared-file',
      title: 'notes.md',
      workspaceId: 'ws-1',
      owner: { entityType: 'workspace', entityId: 'ws-1' },
    }

    /** Opens a chat holding `resources` and records each resource DELETE body. */
    function renderChatRecordingRemovals(resources: MothershipResource[], selected?: string) {
      const history: MothershipChatHistory = {
        id: 'chat-file-tabs',
        title: 'Files',
        messages: [],
        activeStreamId: null,
        resources,
      }
      const removals: unknown[] = []
      mockRequestJson.mockImplementation(async (contract: AnyApiRouteContract, input) => {
        if (contract.path !== '/api/mothership/chat/resources') return { chats: [] }
        removals.push((input as { body: unknown }).body)
        return { resources: [] }
      })
      const { getResult } = renderUseChatInChat(history.id, history, undefined, selected)
      return { history, removals, getResult }
    }

    it('closes a Project file tab by its owner and leaves a workspace file with the same id', async () => {
      const { history, removals, getResult } = renderChatRecordingRemovals(
        [projectFile, workspaceFile],
        getChatResourceSelectionId(projectFile)
      )

      await act(async () => {
        getResult().removeResource(projectFile)
        await sleep(0)
      })

      expect(removals).toEqual([
        {
          chatId: history.id,
          resourceType: 'file',
          resourceId: 'shared-file',
          owner: { entityType: 'project', entityId: 'project-1' },
        },
      ])
      expect(getResult().resources).toEqual([workspaceFile])
      expect(getResult().activeResourceId).not.toBe(getChatResourceSelectionId(projectFile))
    })

    it('closes a workspace file tab named only by type and id, deleting it as stored', async () => {
      const { history, removals, getResult } = renderChatRecordingRemovals([workspaceFile])

      await act(async () => {
        getResult().removeResource({ type: 'file', id: 'shared-file' })
        await sleep(0)
      })

      expect(removals).toEqual([
        {
          chatId: history.id,
          resourceType: 'file',
          resourceId: 'shared-file',
          workspaceId: 'ws-1',
          owner: { entityType: 'workspace', entityId: 'ws-1' },
        },
      ])
      expect(getResult().resources).toEqual([])
    })
  })

  it('restores an explicitly selected Search tab while reconnecting an active turn', async () => {
    const shape = resolveDeploymentShape()
    seedDeploymentShape({ ...shape, features: shape.features })
    const history: MothershipChatHistory = {
      id: 'chat-reconnecting-search',
      title: 'Search',
      activeStreamId: 'accepted-search',
      messages: [
        { id: 'accepted-search', role: 'user', content: 'Find the policy', timestamp: '' },
      ],
      resources: [
        {
          type: 'search',
          id: 'search:workspace:ws-1',
          title: 'Search',
          workspaceId: 'ws-1',
          search: { query: 'policy', scope: { kind: 'workspace', workspaceId: 'ws-1' } },
        },
        {
          type: 'sources',
          id: 'cited-sources',
          title: 'Sources',
          sources: { messageId: 'previous-answer' },
        },
      ],
    }
    const selected = getChatResourceSelectionId(history.resources[0])
    const { getResult } = renderUseChatInChat(history.id, history, undefined, selected, 'assistant')
    expect(getResult().resources).toEqual(history.resources)
    expect(getResult().activeResourceId).toBe(selected)
    await act(async () => {})
    expect(getResult().resources).toEqual(history.resources)
    expect(getResult().activeResourceId).toBe(selected)
  })

  it.each(['workspace', 'organization'] as const)(
    'preserves a %s send stopped during preparation and keeps the next send in that chat',
    async (scope) => {
      if (scope === 'organization') mockUsePathname.mockReturnValue('/o/org-1/home')
      const owner = scope === 'organization' ? { organizationId: 'org-1' } : 'ws-1'
      const { getResult } = renderUseChat(owner, 'agent')
      await act(async () => {
        const sent = getResult().sendMessage('Keep this message even if I stop immediately')
        const stopped = getResult().stopGeneration()
        await Promise.all([sent, stopped])
      })
      expect(state.postBodies).toHaveLength(1)
      expect(state.abortBodies[0]).toMatchObject({
        streamId: state.postBodies[0].userMessageId,
        ...(scope === 'organization' ? { organizationId: 'org-1' } : { workspaceId: 'ws-1' }),
      })
      expect(state.stopBodies[0]).toMatchObject({
        chatId: DEDUPED_CHAT_ID,
        streamId: state.postBodies[0].userMessageId,
      })
      await act(async () => {
        void getResult().sendMessage('Continue in the same chat')
      })
      await waitFor(() => state.postBodies.length === 2)
      expect(state.postBodies[1]).toMatchObject({ chatId: DEDUPED_CHAT_ID, createNewChat: false })
      expect(allQueuedMessages()).toHaveLength(0)
    }
  )

  it.each([
    { surface: 'a new chat', newChatPick: null, storedPick: null, sends: undefined },
    { surface: 'a new chat', newChatPick: 'medium', storedPick: null, sends: 'medium' },
    { surface: 'an existing chat', newChatPick: null, storedPick: null, sends: undefined },
    { surface: 'an existing chat', newChatPick: null, storedPick: 'medium', sends: 'medium' },
  ] as const)(
    'sends effort $sends from $surface only when the user picked one',
    async ({ surface, newChatPick, storedPick, sends }) => {
      state.postBehavior = 'accept'
      useMothershipEffortStore.getState().reset()
      if (newChatPick) useMothershipEffortStore.getState().setNewChatEffort(newChatPick)
      const { getResult } =
        surface === 'a new chat'
          ? renderUseChat('ws-1', 'agent')
          : renderUseChatInChat('chat-effort', {
              id: 'chat-effort',
              title: 'Effort',
              messages: [],
              activeStreamId: null,
              resources: [],
              effort: storedPick,
            })
      await act(async () => {
        await getResult().sendMessage('Plan the launch')
      })
      expect(state.postBodies).toHaveLength(1)
      expect(state.postBodies[0].effort).toBe(sends)
    }
  )

  it('identifies a Stop while an existing-chat query is still cancelling', async () => {
    const { getResult } = renderUseChatInChat('chat-a')
    let releaseCancellation!: () => void
    vi.spyOn(queryClient, 'cancelQueries').mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseCancellation = resolve
        })
    )
    let sent!: Promise<void>
    let stopped!: Promise<void>
    await act(async () => {
      sent = getResult().sendMessage('Stop before the POST')
      stopped = getResult().stopGeneration()
    })
    expect(state.postBodies).toHaveLength(0)
    expect(state.abortBodies[0]?.streamId).toBeTruthy()
    await act(async () => {
      releaseCancellation()
      await Promise.all([sent, stopped])
    })
    expect(state.postBodies[0].userMessageId).toBe(state.abortBodies[0].streamId)
    expect(state.postBodies[0].chatId).toBe('chat-a')
  })

  it('does not navigate from an unmounted stopped send when admission arrives late', async () => {
    let admit!: (response: Response) => void
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/mothership/chat') && init?.method === 'POST') {
        state.postBodies.push(JSON.parse(String(init.body)))
        return new Promise<Response>((resolve) => {
          admit = resolve
        })
      }
      return fetchStub(input, init)
    })
    const { getResult, unmount } = renderUseChat()
    await act(async () => {
      void getResult().sendMessage('Keep my stopped message')
    })
    await waitFor(() => state.postBodies.length === 1)
    let stopped!: Promise<void>
    await act(async () => {
      stopped = getResult().stopGeneration()
    })
    unmount()
    const replace = vi.spyOn(window.history, 'replaceState')
    await act(async () => {
      admit(new Response(null, { headers: { 'x-mothership-chat-id': DEDUPED_CHAT_ID } }))
      await stopped
    })
    expect(replace).not.toHaveBeenCalled()
    expect(state.stopBodies[0]).toMatchObject({ chatId: DEDUPED_CHAT_ID })
  })

  it('bounds the Stop wait without sending a follow-up into a second chat', async () => {
    let admit!: (response: Response) => void
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/mothership/chat') && init?.method === 'POST') {
        state.postBodies.push(JSON.parse(String(init.body)))
        if (state.postBodies.length === 1)
          return new Promise<Response>((resolve) => {
            admit = resolve
          })
        return emptySseResponse()
      }
      return fetchStub(input, init)
    })
    const { getResult } = renderUseChat()
    await act(async () => {
      void getResult().sendMessage('A slowly admitted message')
    })
    await waitFor(() => state.postBodies.length === 1)
    vi.useFakeTimers()
    try {
      let stopped!: Promise<void>
      await act(async () => {
        stopped = getResult().stopGeneration()
        await vi.advanceTimersByTimeAsync(31_000)
      })
      await expect(stopped).resolves.toBeUndefined()
      expect(getResult().error).toEqual({
        title: "Couldn't stop previous response",
        description: 'Operation deadline expired',
      })
      await act(async () => {
        await getResult().sendMessage('Do not create a second chat')
      })
      await act(async () => {
        await getResult().sendMessage('Keep another follow-up here too')
      })
      expect(state.postBodies).toHaveLength(1)
      expect(allQueuedMessages()[0]?.content).toBe('Do not create a second chat')
      await act(async () => {
        admit(new Response(null, { headers: { 'x-mothership-chat-id': DEDUPED_CHAT_ID } }))
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(state.postBodies.length).toBeGreaterThanOrEqual(2)
      expect(state.postBodies[1].chatId).toBe(DEDUPED_CHAT_ID)
      expect(state.postBodies.slice(1).every((body) => body.chatId === DEDUPED_CHAT_ID)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([false, true])(
    'does not interrupt or send a queued edit before submission (explicit ID: %s)',
    async (explicitId) => {
      state.postBehavior = 'task'
      const { getResult } = renderUseChatInChat('chat-a')
      await act(async () => {
        void getResult().sendMessage('Original request')
      })
      await waitFor(() => state.postBodies.length === 1 && getResult().isSending)
      const beforeRender = getResult()
      let queuedId = ''
      await act(async () => {
        void beforeRender.sendMessage('Unfinished correction')
        queuedId = allQueuedMessages()[0].id
        beforeRender.editQueuedMessage(queuedId)
        void beforeRender.sendNow(explicitId ? queuedId : undefined)
      })
      expect(state.abortBodies).toHaveLength(0)
      expect(state.postBodies).toHaveLength(1)
      expect(allQueuedMessages()).toEqual([
        expect.objectContaining({ id: queuedId, content: 'Unfinished correction' }),
      ])
      expect(useMothershipQueueStore.getState().editing['chat-a']).toBe(queuedId)
      state.postBehavior = 'hang'
      await act(async () => {
        void getResult().sendMessage('Finished correction')
        void getResult().sendNow()
      })
      await waitFor(() => state.postBodies.length === 2)
      expect(state.postBodies[1].message).toBe('Finished correction')
      expect(state.abortBodies).toHaveLength(1)
      expect(allQueuedMessages()).toHaveLength(0)
    }
  )

  it('sends the live queue head once without waiting for a render, after Stop settles', async () => {
    state.postBehavior = 'task'
    const { getResult } = renderUseChatInChat('chat-a')
    await act(async () => {
      void getResult().sendMessage('Original request')
    })
    await waitFor(() => state.postBodies.length === 1 && getResult().isSending)
    let releaseStop = () => {}
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve
    })
    let stopRequested = false
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/mothership/chat/abort')) {
        stopRequested = true
        await stopGate
      }
      return fetchStub(input, init)
    })
    state.postBehavior = 'hang'
    const beforeRender = getResult()
    await act(async () => {
      void beforeRender.sendMessage('Use the latest report')
      void beforeRender.sendNow()
      void beforeRender.sendNow()
    })
    try {
      await waitFor(() => stopRequested)
      expect(state.postBodies).toHaveLength(1)
    } finally {
      await act(async () => {
        releaseStop()
      })
    }
    await waitFor(() => state.postBodies.length === 2)
    expect(state.postBodies[1].message).toBe('Use the latest report')
    expect(allQueuedMessages()).toHaveLength(0)
    expect(state.abortBodies).toHaveLength(1)
  })

  describe('Send now steers the running turn', () => {
    async function liveTurn() {
      state.postBehavior = 'task'
      const rendered = renderUseChatInChat('chat-a')
      await act(async () => {
        void rendered.getResult().sendMessage('Original request')
      })
      await waitFor(() => state.postBodies.length === 1 && rendered.getResult().isSending)
      return { ...rendered, streamId: state.postBodies[0].userMessageId }
    }

    async function queueDuringLiveTurn() {
      const rendered = await liveTurn()
      await act(async () => {
        await rendered.getResult().sendMessage('Use the latest report')
      })
      const [queued] = allQueuedMessages()
      return { ...rendered, queued }
    }

    function steerAnswers(...statuses: Array<'queued' | 'applied' | 'not_applied'>) {
      mockSteer.mockImplementation(async (body: { steeringId: string }) => ({
        steeringId: body.steeringId,
        status: statuses[Math.min(mockSteer.mock.calls.length, statuses.length) - 1],
      }))
    }

    const steeringIdSent = () => mockSteer.mock.calls[0][0].steeringId as string

    /** The chat's transcript as read after the run, holding the steer's row its run stored. */
    function transcriptHoldsSteer(streamId: string | undefined) {
      const chat: MothershipChatHistory = {
        id: 'chat-a',
        mode: 'agent',
        title: null,
        messages: [
          {
            id: steeringIdSent(),
            streamId,
            role: 'user',
            content: 'Use the latest report',
            timestamp: new Date().toISOString(),
          },
        ],
        activeStreamId: null,
        resources: [],
      }
      mockRequestJson.mockResolvedValue({ chat })
    }

    it('joins the running turn instead of stopping it and starting another', async () => {
      steerAnswers('queued')
      const { getResult, queued, streamId } = await queueDuringLiveTurn()

      await act(async () => {
        await getResult().sendNow(queued.id)
      })

      expect(mockSteer).toHaveBeenCalledWith(
        expect.objectContaining({ streamId, chatId: 'chat-a', content: 'Use the latest report' })
      )
      expect(state.abortBodies).toHaveLength(0)
      expect(state.postBodies).toHaveLength(1)
      expect(getResult().messageQueue).toHaveLength(0)
      expect(getResult().isSending).toBe(true)
      /** Shown as the user's message in the running turn, ahead of its reply. */
      expect(getResult().messages.map(({ role, content }) => [role, content])).toEqual([
        ['user', 'Original request'],
        ['user', 'Use the latest report'],
        ['assistant', expect.any(String)],
      ])
    })

    it('sends a steer the run ended without as a new turn under its steeringId', async () => {
      steerAnswers('not_applied')
      const { getResult, queued } = await queueDuringLiveTurn()
      state.postBehavior = 'accept'

      await act(async () => {
        await getResult().sendNow(queued.id)
      })

      await waitFor(() => state.postBodies.length === 2)
      expect(state.postBodies[1]).toMatchObject({
        message: 'Use the latest report',
        userMessageId: steeringIdSent(),
      })
    })

    it('asks again with the same input after a steer with no answer, and keeps the run if it holds it', async () => {
      mockSteer
        .mockRejectedValueOnce(new ApiClientError({ status: 502, message: 'lost', body: null }))
        .mockImplementation(async (body: { steeringId: string }) => ({
          steeringId: body.steeringId,
          status: 'queued',
        }))
      const { getResult, queued } = await queueDuringLiveTurn()

      await act(async () => {
        await getResult().sendNow(queued.id)
      })

      expect(mockSteer).toHaveBeenCalledTimes(2)
      expect(mockSteer.mock.calls[1][0]).toEqual(mockSteer.mock.calls[0][0])
      expect(mockSteerDisposition).not.toHaveBeenCalled()
      expect(state.abortBodies).toHaveLength(0)
      expect(getResult().isSending).toBe(true)
      expect(getResult().messageQueue).toHaveLength(0)
    })

    it('stops and sends under its steeringId a steer the run refused when asked again', async () => {
      mockSteer
        .mockRejectedValueOnce(new ApiClientError({ status: 502, message: 'lost', body: null }))
        .mockImplementation(async (body: { steeringId: string }) => ({
          steeringId: body.steeringId,
          status: 'not_applied',
        }))
      const { getResult, queued } = await queueDuringLiveTurn()
      state.postBehavior = 'accept'

      await act(async () => {
        await getResult().sendNow(queued.id)
      })

      await waitFor(() => state.postBodies.length === 2)
      expect(state.abortBodies).toHaveLength(1)
      expect(state.postBodies[1]).toMatchObject({
        message: 'Use the latest report',
        userMessageId: steeringIdSent(),
      })
    })

    /**
     * The worker may still take the first request after Sim's timeout (steer v2 waits on the chat
     * lock), so a steer with no answer stops nothing while its run is live, and is read at its end.
     */
    it('keeps a steer that stays unanswered in the run until the run ends, then reads its fate', async () => {
      mockSteer.mockRejectedValue(new ApiClientError({ status: 502, message: 'lost', body: null }))
      const { getResult, queued } = await queueDuringLiveTurn()

      await act(async () => {
        await getResult().sendNow(queued.id)
      })

      expect(state.abortBodies).toHaveLength(0)
      expect(mockSteerDisposition).not.toHaveBeenCalled()
      expect(getResult().messages.map(({ content }) => content)).toContain('Use the latest report')
      state.postBehavior = 'accept'

      await act(async () => {
        await getResult().stopGeneration()
      })

      await waitFor(() => state.postBodies.length === 2)
      expect(mockSteerDisposition).toHaveBeenCalled()
      expect(state.postBodies[1].userMessageId).toBe(steeringIdSent())
    })

    it('saves the steeringId with the message before the steer goes out, so a reload keeps it', async () => {
      mockSteer.mockImplementation(() => new Promise(() => {}))
      const { getResult, queued, streamId } = await queueDuringLiveTurn()

      await act(async () => {
        void getResult().sendNow(queued.id)
      })
      await waitFor(() => mockSteer.mock.calls.length === 1)

      expect(allQueuedMessages()).toEqual([
        expect.objectContaining({
          id: queued.id,
          steeringId: steeringIdSent(),
          resumeUserMessageId: steeringIdSent(),
          steeredInto: streamId,
        }),
      ])
    })

    it('never puts back a message the user removed while its steer was out', async () => {
      let answerSteer: () => void = () => {}
      mockSteer.mockImplementation(
        (body: { steeringId: string }) =>
          new Promise((resolve) => {
            answerSteer = () => resolve({ steeringId: body.steeringId, status: 'not_applied' })
          })
      )
      const { getResult, queued } = await queueDuringLiveTurn()
      let sending: Promise<void> = Promise.resolve()
      await act(async () => {
        sending = getResult().sendNow(queued.id)
      })
      await waitFor(() => mockSteer.mock.calls.length === 1)

      await act(async () => {
        getResult().removeFromQueue(queued.id)
        answerSteer()
        await sending
      })

      expect(allQueuedMessages()).toHaveLength(0)
      expect(state.abortBodies).toHaveLength(0)
      expect(state.postBodies).toHaveLength(1)
    })

    it('never sends a steer its run applied as a turn, when this tab missed the run saying so', async () => {
      steerAnswers('queued')
      mockSteerDisposition.mockImplementation(async (body: { steeringId: string }) => ({
        steeringId: body.steeringId,
        status: 'applied',
      }))
      const { getResult, queued, streamId } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
      })
      transcriptHoldsSteer(streamId)
      state.postBehavior = 'accept'

      await act(async () => {
        await getResult().stopGeneration()
      })
      await waitFor(() => allQueuedMessages().length === 0)
      await act(async () => {
        await flushMacrotask()
      })

      expect(state.postBodies).toHaveLength(1)
    })

    it('settles a steer its run applied before the steer’s answer came back', async () => {
      let answerSteer: () => void = () => {}
      mockSteer.mockImplementation(
        (body: { steeringId: string }) =>
          new Promise((resolve) => {
            answerSteer = () => resolve({ steeringId: body.steeringId, status: 'queued' })
          })
      )
      mockSteerDisposition.mockRejectedValue(
        new ApiClientError({ status: 502, message: 'unreadable', body: null })
      )
      const { getResult, queued, streamId } = await queueDuringLiveTurn()
      let sending: Promise<void> = Promise.resolve()
      await act(async () => {
        sending = getResult().sendNow(queued.id)
      })
      await waitFor(() => mockSteer.mock.calls.length === 1)
      const applied: MothershipStreamV1EventEnvelope = {
        v: 1,
        seq: 2,
        ts: new Date().toISOString(),
        type: 'run',
        stream: { streamId: streamId ?? '' },
        payload: { kind: 'steering_applied', steeringId: steeringIdSent() },
      }

      await act(async () => {
        state.liveStream?.controller.enqueue(
          new TextEncoder().encode(`data: ${JSON.stringify(applied)}\n\n`)
        )
      })
      await act(async () => {
        answerSteer()
        await sending
      })
      transcriptHoldsSteer(streamId)
      state.postBehavior = 'accept'
      await act(async () => {
        await getResult().stopGeneration()
      })
      await waitFor(() => allQueuedMessages().length === 0)
      await act(async () => {
        await flushMacrotask()
      })

      expect(state.postBodies).toHaveLength(1)
    })

    it('sends a queued steer the stopped run never applied under its steeringId', async () => {
      steerAnswers('queued')
      const { getResult, queued } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
      })
      state.postBehavior = 'accept'

      await act(async () => {
        await getResult().stopGeneration()
      })

      await waitFor(() => state.postBodies.length === 2)
      expect(mockSteer).toHaveBeenCalledOnce()
      expect(mockSteerDisposition).toHaveBeenCalledOnce()
      expect(state.postBodies[1]).toMatchObject({
        message: 'Use the latest report',
        userMessageId: steeringIdSent(),
      })
      expect(
        getResult().messages.filter((message) => message.content === 'Use the latest report')
      ).toHaveLength(1)
    })

    it('shows a steer a run already applied without an error when its turn is refused', async () => {
      steerAnswers('queued')
      const { getResult, queued } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
      })
      state.postBehavior = 'input_applied'

      await act(async () => {
        await getResult().stopGeneration()
      })

      await waitFor(() => state.postBodies.length === 2 && !getResult().isSending)
      expect(state.postBodies[1].userMessageId).toBe(steeringIdSent())
      expect(getResult().error).toBeNull()
      expect(allQueuedMessages()).toHaveLength(0)
      expect(
        getResult().messages.some((message) => message.content.includes('mothership-error'))
      ).toBe(false)
    })

    it('treats admission’s own input_applied refusal as sent, with no error and no retry', async () => {
      steerAnswers('queued')
      const { getResult, queued } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
      })
      state.postBehavior = 'input_applied_refusal'

      await act(async () => {
        await getResult().stopGeneration()
      })

      await waitFor(() => state.postBodies.length === 2 && !getResult().isSending)
      await act(async () => {
        await flushMacrotask()
      })
      expect(state.postBodies).toHaveLength(2)
      expect(getResult().error).toBeNull()
      expect(allQueuedMessages()).toHaveLength(0)
    })

    /** The chat's transcript as the server reads it back mid-turn: the turn's own message only. */
    function readBack(streamId: string | undefined, extra: MothershipChatHistory['messages'] = []) {
      const history: MothershipChatHistory = {
        id: 'chat-a',
        title: null,
        messages: [
          {
            id: streamId ?? '',
            streamId,
            role: 'user',
            content: 'Original request',
            timestamp: new Date().toISOString(),
          },
          ...extra,
        ],
        activeStreamId: streamId ?? null,
        resources: [],
      }
      queryClient.setQueryData(mothershipChatKeys.detail('chat-a'), history)
    }

    it('keeps a steer waiting on its run in view after the page loads again', async () => {
      steerAnswers('queued')
      const { getResult, queued, unmount } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
      })

      await act(async () => {
        unmount()
      })
      const reloaded = renderUseChatInChat('chat-a')
      await waitFor(() => reloaded.getResult() !== undefined)

      expect(reloaded.getResult().messages.map(({ content }) => content)).toContain(
        'Use the latest report'
      )
      expect(reloaded.getResult().messageQueue).toHaveLength(0)
    })

    it('drops a steer waiting on its run once the transcript holds the row its run stored', async () => {
      steerAnswers('queued')
      const { getResult, queued, streamId } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
      })

      await act(async () => {
        readBack(streamId, [
          {
            id: steeringIdSent(),
            streamId,
            role: 'user',
            content: 'Use the latest report',
            timestamp: new Date().toISOString(),
          },
        ])
      })

      await waitFor(() => allQueuedMessages().length === 0)
      expect(
        getResult().messages.filter((message) => message.content === 'Use the latest report')
      ).toHaveLength(1)
    })

    it('keeps an applied steer shown after its run ends until the transcript is read again', async () => {
      steerAnswers('applied')
      const { getResult, queued } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
      })
      mockRequestJson.mockImplementation(() => new Promise(() => {}))
      state.postBehavior = 'accept'

      await act(async () => {
        await getResult().stopGeneration()
      })
      await waitFor(() => !getResult().isSending)
      await act(async () => {
        await flushMacrotask()
      })

      expect(getResult().messages.map(({ content }) => content)).toContain('Use the latest report')
      expect(state.postBodies).toHaveLength(1)
    })

    it('keeps a steer its run applied shown until the transcript is read after the run', async () => {
      steerAnswers('queued')
      mockSteerDisposition.mockImplementation(async (body: { steeringId: string }) => ({
        steeringId: body.steeringId,
        status: 'applied',
      }))
      const { getResult, queued } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
      })
      mockRequestJson.mockImplementation(() => new Promise(() => {}))
      state.postBehavior = 'accept'

      await act(async () => {
        await getResult().stopGeneration()
      })
      await waitFor(() => mockSteerDisposition.mock.calls.length > 0 && !getResult().isSending)
      await act(async () => {
        await flushMacrotask()
      })

      expect(getResult().messages.map(({ content }) => content)).toContain('Use the latest report')
      expect(state.postBodies).toHaveLength(1)
    })

    it.each([
      ['its answer', 'applied', 'not_applied'],
      ['its disposition after the run', 'queued', 'applied'],
    ] as const)(
      'sends the message queued after a steer applied per %s, even if the transcript read hangs',
      async (_, answer, disposition) => {
        steerAnswers(answer)
        mockSteerDisposition.mockImplementation(async (body: { steeringId: string }) => ({
          steeringId: body.steeringId,
          status: disposition,
        }))
        const { getResult, queued } = await queueDuringLiveTurn()
        await act(async () => {
          await getResult().sendNow(queued.id)
          await getResult().sendMessage('And then chart it')
        })
        mockRequestJson.mockImplementation(() => new Promise(() => {}))
        state.postBehavior = 'accept'

        await act(async () => {
          await getResult().stopGeneration()
        })

        await waitFor(() => state.postBodies.length === 2)
        expect(state.postBodies[1].message).toBe('And then chart it')
        expect(getResult().messages.map(({ content }) => content)).toContain(
          'Use the latest report'
        )
      }
    )

    it('holds a new message behind a steer whose run ended before its fate is known', async () => {
      steerAnswers('queued')
      let answerDisposition: () => void = () => {}
      mockSteerDisposition.mockImplementation(
        (body: { steeringId: string }) =>
          new Promise((resolve) => {
            answerDisposition = () =>
              resolve({ steeringId: body.steeringId, status: 'not_applied' })
          })
      )
      const { getResult, queued } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
      })
      state.postBehavior = 'accept'
      await act(async () => {
        await getResult().stopGeneration()
      })
      await waitFor(() => mockSteerDisposition.mock.calls.length > 0 && !getResult().isSending)

      await act(async () => {
        await getResult().sendMessage('And then chart it')
      })
      expect(state.postBodies).toHaveLength(1)
      await act(async () => {
        answerDisposition()
      })

      await waitFor(() => state.postBodies.length >= 2)
      expect(state.postBodies[1]).toMatchObject({
        message: 'Use the latest report',
        userMessageId: steeringIdSent(),
      })
    })

    it('asks again for a steer whose fate is still undecided after its run, then sends it', async () => {
      steerAnswers('queued')
      mockSteerDisposition
        .mockImplementationOnce(async (body: { steeringId: string }) => ({
          steeringId: body.steeringId,
          status: 'queued',
        }))
        .mockImplementation(async (body: { steeringId: string }) => ({
          steeringId: body.steeringId,
          status: 'not_applied',
        }))
      const { getResult, queued } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
      })
      state.postBehavior = 'accept'

      await act(async () => {
        await getResult().stopGeneration()
      })

      await waitFor(() => state.postBodies.length === 2, 8000)
      expect(mockSteerDisposition).toHaveBeenCalledTimes(2)
      expect(state.postBodies[1].userMessageId).toBe(steeringIdSent())
    })

    it('sends a steer whose run is gone under its steeringId instead of hiding it for good', async () => {
      steerAnswers('queued')
      mockSteerDisposition.mockRejectedValue(
        new ApiClientError({ status: 404, message: 'gone', body: null })
      )
      const { getResult, queued } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
      })
      state.postBehavior = 'accept'

      await act(async () => {
        await getResult().stopGeneration()
      })

      await waitFor(() => state.postBodies.length === 2)
      expect(state.postBodies[1].userMessageId).toBe(steeringIdSent())
    })

    it('sends a steer its stopped run never applied before the message queued after it', async () => {
      steerAnswers('queued')
      const { getResult, queued } = await queueDuringLiveTurn()
      await act(async () => {
        await getResult().sendNow(queued.id)
        await getResult().sendMessage('And then chart it')
      })
      state.postBehavior = 'accept'

      await act(async () => {
        await getResult().stopGeneration()
      })

      await waitFor(() => state.postBodies.length >= 2)
      expect(state.postBodies[1]).toMatchObject({
        message: 'Use the latest report',
        userMessageId: steeringIdSent(),
      })
    })

    /**
     * [A, B] queued; Send now on B; the run ends before the steer answers and the queue sends A.
     * B's answer must not stop A's turn: it waits in the queue behind A, under its steeringId.
     */
    it('leaves a steer whose run ended queued behind the turn running now, without stopping it', async () => {
      let answerSteer: (status: 'not_applied') => void = () => {}
      mockSteer.mockImplementation(
        (body: { steeringId: string }) =>
          new Promise((resolve) => {
            answerSteer = (status) => resolve({ steeringId: body.steeringId, status })
          })
      )
      const { getResult } = await liveTurn()
      await act(async () => {
        await getResult().sendMessage('First follow-up')
        await getResult().sendMessage('Second follow-up')
      })
      const [, second] = allQueuedMessages()
      let sending: Promise<void> = Promise.resolve()
      await act(async () => {
        sending = getResult().sendNow(second.id)
      })
      await waitFor(() => mockSteer.mock.calls.length === 1)

      await act(async () => {
        await getResult().stopGeneration()
      })
      await waitFor(() => state.postBodies.length === 2 && getResult().isSending)
      expect(state.postBodies[1].message).toBe('First follow-up')
      await act(async () => {
        answerSteer('not_applied')
        await sending
      })

      expect(state.abortBodies).toHaveLength(1)
      expect(state.postBodies).toHaveLength(2)
      expect(getResult().messageQueue).toEqual([
        expect.objectContaining({
          content: 'Second follow-up',
          resumeUserMessageId: steeringIdSent(),
        }),
      ])
    })
  })

  /**
   * "Send now" on a queued message stops the running turn first. If the user
   * switches chats while that Stop settles, the message is not sent into the
   * other chat; it must go back to its own chat's queue, not vanish.
   */
  it('keeps a send-now message in its chat when the user switches chats during the Stop', async () => {
    state.postBehavior = 'task'
    const { getResult, navigate } = renderUseChatInChat('chat-a')
    await act(async () => {
      void getResult().sendMessage('Original request')
    })
    await waitFor(() => state.postBodies.length === 1 && getResult().isSending)
    let releaseStop = () => {}
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve
    })
    let stopRequested = false
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/mothership/chat/abort')) {
        stopRequested = true
        await stopGate
      }
      return fetchStub(input, init)
    })
    state.postBehavior = 'hang'
    await act(async () => {
      void getResult().sendMessage('Use the latest report')
    })
    await waitFor(() => useMothershipQueueStore.getState().queues['chat-a']?.length === 1)
    await act(async () => {
      void getResult().sendNow()
    })
    await waitFor(() => stopRequested)

    navigate('chat-b', {
      id: 'chat-b',
      mode: 'agent',
      title: 'Other chat',
      messages: [],
      activeStreamId: null,
      resources: [],
    })
    await act(async () => {
      releaseStop()
      await sleep(200)
    })

    expect(state.postBodies).toHaveLength(1)
    expect(
      (useMothershipQueueStore.getState().queues['chat-a'] ?? []).map((message) => message.content)
    ).toEqual(['Use the latest report'])
    /* The Stop settled, so the message must not stop whatever runs when it goes out. */
    expect(
      useMothershipQueueStore.getState().queues['chat-a']?.[0]?.queuedSendHandoff
    ).not.toHaveProperty('stopRequired', true)
  })

  it('surfaces an explicit admission rejection without reconnecting or marking the user turn stopped', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/mothership/chat' && init?.method === 'POST')
        return Response.json(
          { error: 'Fast Search is unavailable for this request' },
          { status: 400 }
        )
      return fetchStub(input, init)
    })
    vi.stubGlobal('fetch', fetch)
    const { getResult } = renderUseChat({ organizationId: 'org-a' }, 'assistant')
    await act(async () => {
      await getResult().sendMessage('Find Orion', undefined, undefined, {
        assistantSearchLevel: 'fast',
      })
    })
    expect(getResult().error).toEqual({
      title: "Couldn't send message",
      description: 'Fast Search is unavailable for this request',
    })
    expect(getResult().isSending).toBe(false)
    /** The refused message waits in the queue for the user, never as a stopped turn. */
    expect(getResult().messages).toEqual([])
    expect(allQueuedMessages()).toEqual([
      expect.objectContaining({ content: 'Find Orion', hold: 'refused' }),
    ])
    expect(fetch.mock.calls.some(([input]) => String(input).includes('/stream'))).toBe(false)
  })

  it.each(['initial', 'tail'] as const)(
    'recovers a silent %s connection after a tool group without refresh or resending',
    async (connection) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let unmount: (() => void) | undefined
      try {
        const history: MothershipChatHistory = {
          id: 'chat-silent-stream',
          title: 'Silent stream',
          messages: [],
          activeStreamId: null,
          resources: [],
        }
        const cancelled = vi.fn()
        const cursors: string[] = []
        let recovered = false
        let tailReads = 0
        let streamId = ''
        const textEvent = (): MothershipStreamV1EventEnvelope => ({
          v: 1,
          seq: 3,
          ts: new Date().toISOString(),
          type: 'text',
          stream: { streamId },
          payload: { channel: 'assistant', text: 'The work continued.' },
        })
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          if (url === '/api/mothership/chat' && init?.method === 'POST') {
            const sent = JSON.parse(String(init.body))
            state.postBodies.push(sent)
            streamId = sent.userMessageId
            const events: MothershipStreamV1EventEnvelope[] = [
              {
                v: 1,
                seq: 1,
                ts: new Date().toISOString(),
                type: 'tool',
                stream: { streamId },
                payload: {
                  phase: 'call',
                  executor: 'go',
                  mode: 'sync',
                  toolName: 'run_code',
                  toolCallId: 'finished-tool',
                  arguments: { code: 'return 1' },
                },
              },
              {
                v: 1,
                seq: 2,
                ts: new Date().toISOString(),
                type: 'tool',
                stream: { streamId },
                payload: {
                  phase: 'result',
                  toolName: 'run_code',
                  toolCallId: 'finished-tool',
                  success: true,
                  output: { value: 1 },
                },
              },
            ]
            return new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  for (const event of events)
                    controller.enqueue(
                      new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)
                    )
                  if (connection === 'tail') controller.close()
                },
                cancel: cancelled,
              }),
              {
                headers: {
                  'Content-Type': 'text/event-stream',
                  'x-mothership-chat-id': history.id,
                },
              }
            )
          }
          if (url.includes('/api/mothership/chat/stream')) {
            const params = new URL(url, 'https://sim.test').searchParams
            if (params.get('batch') === 'true') {
              cursors.push(params.get('after') ?? '')
              recovered = connection === 'initial' || tailReads > 0
              return Response.json({
                success: true,
                status: 'streaming',
                events: recovered ? [{ eventId: 3, streamId, event: textEvent() }] : [],
              })
            }
            tailReads++
            return new Response(new ReadableStream<Uint8Array>({ cancel: cancelled }), {
              headers: { 'Content-Type': 'text/event-stream' },
            })
          }
          return fetchStub(input, init)
        })
        const mounted = renderUseChatInChat(history.id, history)
        unmount = mounted.unmount
        const { getResult } = mounted
        await act(async () => {
          void getResult().sendMessage('Keep working')
        })
        await act(async () => vi.advanceTimersByTimeAsync(0))
        expect(
          getResult()
            .messages.flatMap((message) => message.contentBlocks ?? [])
            .find((block) => block.toolCall?.id === 'finished-tool')?.toolCall?.status
        ).toBe('success')
        expect(recovered).toBe(false)
        await act(async () => vi.advanceTimersByTimeAsync(45_000))
        expect(recovered).toBe(true)
        expect(cursors.every((cursor) => cursor === '2')).toBe(true)
        expect(cancelled).toHaveBeenCalledTimes(1)
        expect(
          getResult()
            .messages.filter((message) => message.role === 'assistant')
            .map((message) => message.content)
        ).toEqual(['The work continued.'])
        expect(getResult().isSending).toBe(true)
        expect(getResult().error).toBeNull()
        expect(state.postBodies).toHaveLength(1)
        expect(state.abortBodies).toHaveLength(0)
      } finally {
        unmount?.()
        vi.useRealTimers()
      }
    }
  )

  it('recovers a running turn after reconnect exhaustion without reloading or resending', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let online = false
      let recoveredTail = false
      let failedReconnects = 0
      const history: MothershipChatHistory = {
        id: 'chat-reconnect-exhausted',
        mode: 'agent',
        title: 'Reconnect',
        messages: [],
        activeStreamId: null,
        resources: [],
      }
      mockRequestJson.mockImplementation(() =>
        Promise.resolve({
          chat: {
            ...history,
            activeStreamId: state.postBodies[0]?.userMessageId ?? null,
          },
        })
      )
      state.postBehavior = 'accept'
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
        if (!online) {
          failedReconnects++
          throw new TypeError('Failed to fetch')
        }
        if (url.includes('batch=true')) {
          return Response.json({ success: true, events: [], status: 'streaming' })
        }
        recoveredTail = true
        return new Response(new ReadableStream<Uint8Array>(), {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      })
      const { getResult } = renderUseChatInChat(history.id, history)
      await act(async () => {
        void getResult().sendMessage('Continue working')
      })
      for (let second = 0; second < 240 && failedReconnects < 12; second++) {
        await act(async () => vi.advanceTimersByTimeAsync(1_000))
      }
      expect(failedReconnects).toBeGreaterThanOrEqual(12)
      online = true
      await act(async () => vi.advanceTimersByTimeAsync(30_000))
      expect(recoveredTail).toBe(true)
      expect(getResult().isSending).toBe(true)
      expect(state.postBodies).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  /**
   * A send retried after a network blip comes back as a duplicate of the turn its first attempt
   * started. When reconnecting to that turn runs out, the turn is still running on the server, so
   * the next return to the tab must re-attach to it rather than treat it as finished.
   */
  it('re-attaches to a deduplicated turn after its reconnect runs out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let online = true
      let recoveredTail = false
      let failedReconnects = 0
      const history: MothershipChatHistory = {
        id: 'chat-deduped-exhausted',
        mode: 'agent',
        title: 'Deduplicated',
        messages: [],
        activeStreamId: null,
        resources: [],
      }
      mockRequestJson.mockImplementation(() =>
        Promise.resolve({
          chat: { ...history, activeStreamId: state.postBodies[0]?.userMessageId ?? null },
        })
      )
      state.postBehavior = 'deduped'
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
        if (!online) {
          failedReconnects++
          throw new TypeError('Failed to fetch')
        }
        if (url.includes('batch=true')) {
          /** The duplicate check finds the turn; the network drops right after it. */
          if (!recoveredTail && failedReconnects === 0) online = false
          return Response.json({ success: true, events: [], status: 'streaming' })
        }
        recoveredTail = true
        return new Response(new ReadableStream<Uint8Array>(), {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      })
      const { getResult } = renderUseChatInChat(history.id, history)
      await act(async () => {
        void getResult().sendMessage('Sent again after a blip', undefined, undefined, {
          resumeUserMessageId: 'first-attempt',
        })
      })
      for (let second = 0; second < 240 && failedReconnects < 11; second++) {
        await act(async () => vi.advanceTimersByTimeAsync(1_000))
      }
      expect(failedReconnects).toBeGreaterThanOrEqual(11)

      online = true
      await act(async () => vi.advanceTimersByTimeAsync(30_000))
      expect(recoveredTail).toBe(true)
      expect(getResult().isSending).toBe(true)
      expect(state.postBodies).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  /**
   * The reply broke off after the message was sent, and reconnecting to it ran out. The chat says
   * the reply could not be resumed, not that the message could not be sent, and shows no transport
   * internals.
   */
  it('reports a reply that could not be resumed, not a failed send, when its reconnect runs out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let failedReconnects = 0
      const history: MothershipChatHistory = {
        id: 'chat-reply-broke-off',
        mode: 'agent',
        title: 'Broke off',
        messages: [],
        activeStreamId: null,
        resources: [],
      }
      mockRequestJson.mockImplementation(() =>
        Promise.resolve({
          chat: { ...history, activeStreamId: state.postBodies[0]?.userMessageId ?? null },
        })
      )
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          return new Response(
            new ReadableStream<Uint8Array>({
              start: (controller) => controller.error(new TypeError('network error')),
            }),
            { headers: { 'Content-Type': 'text/event-stream' } }
          )
        }
        if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
        failedReconnects++
        return Response.json({ error: 'Unavailable' }, { status: 503 })
      })
      const { getResult } = renderUseChatInChat(history.id, history)
      await act(async () => {
        void getResult().sendMessage('Write the report')
      })
      for (let second = 0; second < 240 && failedReconnects < 11; second++) {
        await act(async () => vi.advanceTimersByTimeAsync(1_000))
      }
      await act(async () => vi.advanceTimersByTimeAsync(0))
      expect(failedReconnects).toBeGreaterThanOrEqual(11)
      expect(getResult().error).toEqual({
        title: "Couldn't resume response",
        description: 'The latest response may be incomplete',
      })
    } finally {
      vi.useRealTimers()
    }
  })

  /** An error in a lane the orchestrator recovered from is part of the reply, not the turn's outcome. */
  it('raises no error for a recovered error frame in a turn that completes', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-recovered-lane-error',
      mode: 'agent',
      title: 'Recovered',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
        return fetchStub(input, init)
      }
      const { userMessageId: streamId } = JSON.parse(String(init.body))
      const frames: MothershipStreamV1EventEnvelope[] = [
        {
          v: 1,
          seq: 1,
          ts: new Date().toISOString(),
          type: 'error',
          stream: { streamId },
          payload: { message: 'A search lane timed out', code: 'lane_failed' },
        },
        {
          v: 1,
          seq: 2,
          ts: new Date().toISOString(),
          type: 'complete',
          stream: { streamId },
          payload: { status: MothershipStreamV1CompletionStatus.complete },
        },
      ]
      return new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(''), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await act(async () => {
      await getResult().sendMessage('Search everything')
    })
    await waitFor(() => !getResult().isSending)
    expect(getResult().error).toBeNull()
  })

  /**
   * A message queued behind a running turn goes out when that turn ends. If the chat still holds
   * that turn for a moment, the refusal is an ordinary busy chat: nothing was stopped, so it is
   * retried on its own rather than reported as a Stop that failed and held for the user.
   */
  it('retries a queued follow-up refused by the turn it queued behind, with no Stop error', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-queued-behind-turn',
      mode: 'agent',
      title: 'Queued',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    state.postBehavior = 'task'
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
        return fetchStub(input, init)
      }
      if (state.postBodies.length === 0) return fetchStub(input, init)
      state.postBodies.push(JSON.parse(String(init.body)))
      return Response.json(
        { error: 'A response is already in progress', activeStreamId: state.liveStream?.streamId },
        { status: 409 }
      )
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await act(async () => {
      void getResult().sendMessage('First')
    })
    await waitFor(() => state.liveStream !== undefined)
    await act(async () => {
      await getResult().sendMessage('Follow-up')
    })
    const streamId = state.liveStream?.streamId as string
    const complete: MothershipStreamV1EventEnvelope = {
      v: 1,
      seq: 2,
      ts: new Date().toISOString(),
      type: 'complete',
      stream: { streamId },
      payload: { status: MothershipStreamV1CompletionStatus.complete },
    }
    await act(async () => {
      state.liveStream?.controller.enqueue(
        new TextEncoder().encode(`data: ${JSON.stringify(complete)}\n\n`)
      )
      state.liveStream?.controller.close()
    })
    await waitFor(() => state.postBodies.length === 2)
    await waitFor(() => (useMothershipQueueStore.getState().queues[history.id]?.length ?? 0) === 1)

    const [requeued] = useMothershipQueueStore.getState().queues[history.id] ?? []
    expect(requeued.hold).toBeUndefined()
    expect(requeued.retry).toBeDefined()
    expect(getResult().error).toBeNull()
  })

  /**
   * A message typed while a Stop is in flight goes out once the Stop settles. When the Stop fails
   * instead, it must not wait on the user for good, holding back every later message with nothing
   * on screen to say why: it retries like a busy chat.
   */
  it('retries a message queued behind a Stop that failed instead of holding the queue', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-queued-behind-failed-stop',
      mode: 'agent',
      title: 'Stop failed',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    state.postBehavior = 'task'
    state.abortSettlements = [false, false]
    const { getResult } = renderUseChatInChat(history.id, history)
    await act(async () => {
      void getResult().sendMessage('Long task')
    })
    await waitFor(() => state.liveStream !== undefined)
    let stopping: Promise<void> | undefined
    await act(async () => {
      stopping = getResult()
        .stopGeneration()
        .catch(() => {})
      await getResult().sendMessage('Typed while stopping')
    })
    await act(async () => {
      await stopping
    })
    await waitFor(() => (useMothershipQueueStore.getState().queues[history.id]?.length ?? 0) === 1)

    const [requeued] = useMothershipQueueStore.getState().queues[history.id] ?? []
    expect(requeued.content).toBe('Typed while stopping')
    expect(requeued.hold).toBeUndefined()
    expect(requeued.retry).toBeDefined()
    expect(state.postBodies).toHaveLength(1)
  })

  /**
   * A message queued during a Stop waits on it. Send now on a second message during that Stop
   * cannot stop it again and hands that message back, but must leave the first one's turn alone:
   * once the Stop settles it streams with its Stop button showing.
   */
  it('keeps Stop on the turn a queued message starts after a Send now during the same Stop', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-send-now-during-stop',
      mode: 'agent',
      title: 'Send now',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    state.postBehavior = 'task'
    let releasePersistence = () => {}
    const persistenceGate = new Promise<void>((resolve) => {
      releasePersistence = resolve
    })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/mothership/chat/stop')) await persistenceGate
      return fetchStub(input, init)
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await act(async () => {
      void getResult().sendMessage('Long task')
    })
    await waitFor(() => state.liveStream !== undefined)
    let stopping: Promise<void> = Promise.resolve()
    await act(async () => {
      stopping = getResult().stopGeneration()
      await getResult().sendMessage('Queued during the Stop')
      await getResult().sendMessage('Sent now during the Stop')
    })
    const sentNow = allQueuedMessages().find(
      (message) => message.content === 'Sent now during the Stop'
    )
    if (!sentNow) throw new Error('The Send-now message is missing')
    await act(async () => {
      await getResult().sendNow(sentNow.id)
    })
    await act(async () => {
      releasePersistence()
      await stopping
    })
    await waitFor(() => state.postBodies.length >= 2)
    await waitFor(() => getResult().isSending)
    expect(state.postBodies.map((body) => body.message)).toEqual([
      'Long task',
      'Queued during the Stop',
    ])
  })

  /**
   * In a new chat the user queues a follow-up and sends it now before the first message's chat is
   * known, which stops that first reply, then opens another chat on a surface that stays mounted.
   * When the Stop settles, the follow-up belongs to the chat it was written in, never the one now
   * on screen.
   */
  it('never sends a message queued behind a Stop into the chat opened since', async () => {
    const otherChat: MothershipChatHistory = {
      id: 'chat-opened-during-stop',
      mode: 'agent',
      title: 'Other',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: otherChat }))
    let releaseAbort = () => {}
    const abortGate = new Promise<void>((resolve) => {
      releaseAbort = resolve
    })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/mothership/chat/abort')) await abortGate
      return fetchStub(input, init)
    })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData(mothershipChatKeys.detail(otherChat.id), otherChat)
    const root = createRoot(document.createElement('div'))
    mountedRoots.push(root)
    const shown: { chatId?: string } = {}
    let result: ReturnType<typeof useChat> | undefined
    function Probe() {
      result = useChat('ws-1', shown.chatId)
      return null
    }
    const render = () =>
      act(() =>
        root.render(
          <ToastProvider>
            <QueryClientProvider client={queryClient}>
              <Probe />
            </QueryClientProvider>
          </ToastProvider>
        )
      )
    const getResult = () => {
      if (!result) throw new Error('Hook result is not ready')
      return result
    }
    render()
    await act(async () => {
      void getResult().sendMessage('First message')
    })
    await waitFor(() => state.postBodies.length === 1)
    await act(async () => {
      await getResult().sendMessage('Follow-up for the first chat')
    })
    const [followUp] = allQueuedMessages()
    let sendingNow: Promise<void> = Promise.resolve()
    await act(async () => {
      sendingNow = getResult().sendNow(followUp.id)
    })
    await waitFor(() => getResult().dispatchingHeadId === followUp.id)
    shown.chatId = otherChat.id
    mockUsePathname.mockReturnValue(`/workspace/ws-1/chat/${otherChat.id}`)
    render()
    await act(async () => {
      releaseAbort()
      await sendingNow
    })
    await waitFor(() => getResult().dispatchingHeadId === null)

    expect(state.postBodies.map((body) => body.message)).toEqual(['First message'])
    expect(allQueuedMessages().map((message) => message.content)).toEqual([
      'Follow-up for the first chat',
    ])
    expect(useMothershipQueueStore.getState().queues[otherChat.id] ?? []).toEqual([])
  })

  /**
   * The user stopped a send the server had not answered yet, and the server then refused it: the
   * message is in no transcript, so it goes back to the queue for the user instead of vanishing.
   */
  it.each([
    ['a server error', () => Response.json({ error: 'Unavailable' }, { status: 503 })],
    [
      'a busy chat',
      () => Response.json({ error: 'A response is already in progress' }, { status: 409 }),
    ],
  ] as const)('returns a send stopped before %s refused it to the user', async (_, refusal) => {
    const history: MothershipChatHistory = {
      id: 'chat-stopped-then-refused',
      mode: 'agent',
      title: 'Stopped',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    const post = holdFirstSend()
    const { getResult } = renderUseChatInChat(history.id, history)
    let sending: Promise<void> = Promise.resolve()
    await act(async () => {
      sending = getResult().sendMessage('Never mind')
    })
    await waitFor(() => state.postBodies.length === 1)
    let stopping: Promise<void> = Promise.resolve()
    await act(async () => {
      stopping = getResult().stopGeneration()
    })
    await act(async () => {
      post.resolve(refusal())
      await stopping
      await sending
    })
    expect(allQueuedMessages()).toEqual([
      expect.objectContaining({ content: 'Never mind', hold: 'refused' }),
    ])
    expect(state.postBodies).toHaveLength(1)
  })

  /** The first message of a new chat, refused after the user moved on from it, is not lost. */
  it('returns a first message refused after the user moved on from its new chat', async () => {
    const post = holdFirstSend()
    const { getResult } = renderUseChat()
    let sending: Promise<void> = Promise.resolve()
    await act(async () => {
      sending = getResult().sendMessage('Draft the plan')
    })
    await waitFor(() => state.postBodies.length === 1)
    await act(async () => {
      void getResult().stopGeneration()
    })
    await act(async () => {
      post.resolve(Response.json({ error: 'That file type is not supported' }, { status: 400 }))
      await sending
    })

    expect(allQueuedMessages()).toEqual([
      expect.objectContaining({ content: 'Draft the plan', hold: 'refused' }),
    ])
    expect(state.postBodies).toHaveLength(1)
  })

  /**
   * The first message of a new chat is refused. It goes back to the queue marked as not delivered,
   * as a refused message in an existing chat does, instead of lingering only on screen until the
   * next send replaces it.
   */
  it('returns a refused first message of a new chat to its queue', async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
        return fetchStub(input, init)
      }
      state.postBodies.push(JSON.parse(String(init.body)))
      return Response.json({ error: 'That file type is not supported' }, { status: 400 })
    })
    const { getResult } = renderUseChat()
    await act(async () => {
      await getResult().sendMessage('Summarize this')
    })
    await waitFor(() => !getResult().isSending)

    expect(allQueuedMessages()).toEqual([
      expect.objectContaining({ content: 'Summarize this', hold: 'refused' }),
    ])
    expect(getResult().messages).toEqual([])
    expect(getResult().error).toEqual({
      title: "Couldn't send message",
      description: 'That file type is not supported',
    })
  })

  /** A replayed batch that already ends the turn needs no live tail, so Stop does not linger. */
  it('opens no live tail when the replayed batch already holds the end of the turn', async () => {
    const streamId = 'stream-ended-in-batch'
    const history: MothershipChatHistory = {
      id: 'chat-ended-in-batch',
      mode: 'agent',
      title: 'Ended',
      messages: [
        { id: streamId, role: 'user', content: 'Go', timestamp: new Date().toISOString() },
      ],
      activeStreamId: streamId,
      resources: [],
    }
    mockRequestJson.mockImplementation(() =>
      Promise.resolve({ chat: { ...history, activeStreamId: null } })
    )
    let tailReads = 0
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
      if (!url.includes('batch=true')) {
        tailReads++
        return new Response(new ReadableStream<Uint8Array>(), {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      }
      const envelope = { v: 1 as const, ts: '', stream: { streamId } }
      const events: PersistedStreamEventEnvelope[] = [
        { ...envelope, seq: 1, type: 'text', payload: { channel: 'assistant', text: 'Done.' } },
        {
          ...envelope,
          seq: 2,
          type: 'complete',
          payload: { status: MothershipStreamV1CompletionStatus.complete },
        },
      ]
      return Response.json({
        success: true,
        events: events.map((event) => ({ eventId: event.seq, streamId, event })),
        status: 'active',
      })
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await waitFor(() => !getResult().isSending)
    expect(tailReads).toBe(0)
  })

  /**
   * A turn refused under a steer a run already applied is over once refused. Resuming it from a
   * later connection must not read its error terminal as a failure.
   */
  it('ends a refused turn at its refusal instead of resuming it into a failure', async () => {
    const streamId = 'stream-refused-steer'
    const history: MothershipChatHistory = {
      id: 'chat-refused-steer',
      mode: 'agent',
      title: 'Refused',
      messages: [
        { id: streamId, role: 'user', content: 'Go', timestamp: new Date().toISOString() },
      ],
      activeStreamId: streamId,
      resources: [],
    }
    mockRequestJson.mockImplementation(() =>
      Promise.resolve({ chat: { ...history, activeStreamId: null } })
    )
    const envelope = { v: 1 as const, ts: '', stream: { streamId } }
    let tailReads = 0
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
      if (!url.includes('batch=true')) {
        tailReads++
        const complete: PersistedStreamEventEnvelope = {
          ...envelope,
          seq: 2,
          type: 'complete',
          payload: { status: MothershipStreamV1CompletionStatus.error },
        }
        return new Response(`data: ${JSON.stringify(complete)}\n\n`, {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      }
      const refusal: PersistedStreamEventEnvelope = {
        ...envelope,
        seq: 1,
        type: 'error',
        payload: {
          message: 'This message was already included in the response it steered.',
          code: 'input_applied',
        },
      }
      return Response.json({
        success: true,
        events: [{ eventId: 1, streamId, event: refusal }],
        status: 'active',
      })
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await waitFor(() => !getResult().isSending)
    expect(tailReads).toBe(0)
    expect(getResult().error).toBeNull()
    expect(
      getResult().messages.some((message) => message.content.includes('mothership-error'))
    ).toBe(false)
  })

  /** Leaving a chat mid-turn closes its live connection instead of leaving it open, unread. */
  it('closes the live tail of a chat the user leaves mid-turn', async () => {
    const streamId = 'stream-left-mid-turn'
    const history: MothershipChatHistory = {
      id: 'chat-left-mid-turn',
      mode: 'agent',
      title: 'Left',
      messages: [
        { id: streamId, role: 'user', content: 'Go', timestamp: new Date().toISOString() },
      ],
      activeStreamId: streamId,
      resources: [],
    }
    const nextChat: MothershipChatHistory = {
      id: 'chat-opened-next',
      mode: 'agent',
      title: 'Next',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: nextChat }))
    let tailSignal: AbortSignal | undefined
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
      if (url.includes('batch=true')) {
        return Response.json({ success: true, events: [], status: 'active' })
      }
      tailSignal = init?.signal ?? undefined
      return new Response(new ReadableStream<Uint8Array>(), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })
    const { navigate } = renderUseChatInChat(history.id, history)
    await waitFor(() => tailSignal !== undefined)
    expect(tailSignal?.aborted).toBe(false)
    navigate(nextChat.id, nextChat)
    expect(tailSignal?.aborted).toBe(true)
  })

  /** A chat deleted or no longer the viewer's cannot load on a retry, so none is offered. */
  it.each([401, 403, 404])(
    'reports a chat whose read is refused (%s) as unavailable, with no retry',
    async (status) => {
      mockRequestJson.mockRejectedValue(
        new ApiClientError({ status, message: 'Chat not found', body: null })
      )
      const { getResult } = renderUseChatInChat('chat-refused')
      await waitFor(() => !getResult().isChatHistoryPending)
      expect(getResult().isChatUnavailable).toBe(true)
      expect(getResult().retryChatHistory).toBeUndefined()
      expect(getResult().error).toBeNull()
    }
  )

  it('offers a retry for a chat whose read failed for another reason', async () => {
    mockRequestJson.mockRejectedValue(
      new ApiClientError({ status: 503, message: 'Unavailable', body: null })
    )
    const { getResult } = renderUseChatInChat('chat-read-failed')
    await waitFor(() => !getResult().isChatHistoryPending)
    expect(getResult().isChatUnavailable).toBe(false)
    expect(getResult().retryChatHistory).toBeDefined()
  })

  /** A session that expired mid-turn cannot reconnect, so the stream is not asked again and again. */
  it('stops reconnecting once the stream refuses the viewer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let refusedReads = 0
      const history: MothershipChatHistory = {
        id: 'chat-reconnect-refused',
        mode: 'agent',
        title: 'Refused',
        messages: [],
        activeStreamId: null,
        resources: [],
      }
      mockRequestJson.mockImplementation(() =>
        Promise.resolve({
          chat: { ...history, activeStreamId: state.postBodies[0]?.userMessageId ?? null },
        })
      )
      state.postBehavior = 'accept'
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!String(input).includes('/api/mothership/chat/stream')) return fetchStub(input, init)
        refusedReads++
        return Response.json({ error: 'Unauthorized' }, { status: 401 })
      })
      const { getResult } = renderUseChatInChat(history.id, history)
      await act(async () => {
        void getResult().sendMessage('Keep going')
      })
      for (let second = 0; second < 300; second++) {
        await act(async () => vi.advanceTimersByTimeAsync(1_000))
      }
      expect(refusedReads).toBeLessThanOrEqual(3)
      expect(getResult().isSending).toBe(false)
      expect(getResult().error?.title).toBe("Couldn't resume response")
    } finally {
      vi.useRealTimers()
    }
  })

  /**
   * After the user leaves and returns once, the return recovery owns the stream for
   * the rest of the turn. When the network then drops, its tail either goes silent
   * (the socket stalls) or fails into the reconnect backoff, which grows to 30s.
   * Coming back online must re-attach at once, as it does while the send still owns
   * the stream, instead of waiting out the idle timeout or the backoff.
   */
  it.each(['stalled', 'failed'] as const)(
    're-attaches at once when the network returns to a return recovery whose tail %s',
    async (tailOutcome) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        let online = true
        let backOnline = false
        let tailOpenedAfterReturn = false
        let failedReconnects = 0
        const openTails: ReadableStreamDefaultController<Uint8Array>[] = []
        const history: MothershipChatHistory = {
          id: `chat-recovery-${tailOutcome}`,
          mode: 'agent',
          title: 'Recovery',
          messages: [],
          activeStreamId: null,
          resources: [],
        }
        mockRequestJson.mockImplementation(() =>
          Promise.resolve({
            chat: { ...history, activeStreamId: state.postBodies[0]?.userMessageId ?? null },
          })
        )
        state.postBehavior = 'accept'
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
          if (!online) {
            failedReconnects++
            throw new TypeError('Failed to fetch')
          }
          if (url.includes('batch=true')) {
            return Response.json({ success: true, events: [], status: 'streaming' })
          }
          if (backOnline) tailOpenedAfterReturn = true
          return new Response(
            new ReadableStream<Uint8Array>({
              start: (controller) => void openTails.push(controller),
            }),
            { headers: { 'Content-Type': 'text/event-stream' } }
          )
        })
        const { getResult } = renderUseChatInChat(history.id, history)
        await act(async () => {
          void getResult().sendMessage('Keep going while I am away')
        })
        await act(async () => vi.advanceTimersByTimeAsync(100))
        await act(async () => {
          window.dispatchEvent(new Event('pageshow'))
          await vi.advanceTimersByTimeAsync(100)
        })
        expect(openTails.length).toBeGreaterThan(0)

        online = false
        if (tailOutcome === 'failed') {
          await act(async () => {
            for (const tail of openTails.splice(0)) tail.error(new TypeError('network error'))
            await vi.advanceTimersByTimeAsync(0)
          })
          for (let second = 0; second < 120 && failedReconnects < 6; second++) {
            await act(async () => vi.advanceTimersByTimeAsync(1_000))
          }
          expect(failedReconnects).toBeGreaterThanOrEqual(6)
        } else {
          await act(async () => vi.advanceTimersByTimeAsync(20_000))
        }

        online = true
        backOnline = true
        await act(async () => {
          window.dispatchEvent(new Event('online'))
          await vi.advanceTimersByTimeAsync(500)
        })

        expect(tailOpenedAfterReturn).toBe(true)
        expect(getResult().isSending).toBe(true)
        expect(state.postBodies).toHaveLength(1)
      } finally {
        vi.useRealTimers()
      }
    }
  )

  /**
   * The turn ends on the server while this surface's reader is silent (a stalled
   * socket, or a recovery a later return superseded), so it never sees `complete`.
   * The next return reads a chat with no running turn; it must resolve the stream
   * it still shows as running instead of leaving the chat stuck on Stop.
   */
  it('finishes a turn that ended while its reader was silent when the user returns', async () => {
    let turnRunning = true
    const history: MothershipChatHistory = {
      id: 'chat-ended-while-silent',
      mode: 'agent',
      title: 'Ended while silent',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() =>
      Promise.resolve({
        chat: {
          ...history,
          activeStreamId: turnRunning ? (state.postBodies[0]?.userMessageId ?? null) : null,
        },
      })
    )
    state.postBehavior = 'accept'
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
      if (url.includes('batch=true')) {
        return Response.json({
          success: true,
          events: [],
          status: turnRunning ? 'streaming' : 'complete',
        })
      }
      return new Response(new ReadableStream<Uint8Array>(), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await act(async () => {
      void getResult().sendMessage('Finish while I am away')
    })
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'))
      await sleep(100)
    })
    expect(getResult().isSending).toBe(true)

    turnRunning = false
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => !getResult().isSending)

    expect(state.postBodies).toHaveLength(1)
  })

  /** The chat was deleted while its turn ran: a return that finds it gone settles the turn. */
  it('settles a running turn when the user returns to find its chat gone', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-deleted-while-away',
      mode: 'agent',
      title: 'Deleted while away',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    let chatDeleted = false
    mockRequestJson.mockImplementation(() =>
      chatDeleted
        ? Promise.reject(new ApiClientError({ status: 404, message: 'Not found', body: null }))
        : Promise.resolve({
            chat: { ...history, activeStreamId: state.postBodies[0]?.userMessageId ?? null },
          })
    )
    state.postBehavior = 'accept'
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
      if (url.includes('batch=true')) {
        return Response.json({ success: true, events: [], status: 'streaming' })
      }
      return new Response(new ReadableStream<Uint8Array>(), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await act(async () => {
      void getResult().sendMessage('Keep going while I am away')
    })
    await waitFor(() => state.postBodies.length === 1 && getResult().isSending)

    chatDeleted = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => !getResult().isSending)
  })

  /**
   * Before its POST is admitted a send shows as running, but the chat cannot list
   * it yet. A return event in that window must leave the POST alone.
   */
  it('does not abort a send still waiting for admission when the user returns', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-pending-admission',
      mode: 'agent',
      title: 'Pending admission',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    let postSignal: AbortSignal | undefined
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/mothership/chat' && init?.method === 'POST') {
        state.postBodies.push(JSON.parse(String(init.body)))
        postSignal = init.signal ?? undefined
        return new Promise<Response>(() => {})
      }
      return fetchStub(input, init)
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await act(async () => {
      void getResult().sendMessage('Still being admitted')
    })
    await waitFor(() => postSignal !== undefined)

    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await sleep(200)
    })

    expect(postSignal?.aborted).toBe(false)
    expect(getResult().isSending).toBe(true)
  })

  /**
   * The server admitted the send and finished its turn, but the POST's answer
   * never arrived. Once the chat holds the message, a return resolves the turn
   * rather than leaving the chat on Stop behind a POST that will not answer.
   */
  it('finishes an admitted turn whose POST never answered when the user returns', async () => {
    let admitted = false
    const history: MothershipChatHistory = {
      id: 'chat-admitted-unanswered',
      mode: 'agent',
      title: 'Admitted, unanswered',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => {
      const userMessageId = state.postBodies[0]?.userMessageId
      return Promise.resolve({
        chat: {
          ...history,
          messages:
            admitted && userMessageId
              ? [
                  { id: userMessageId, role: 'user', content: 'Answer lost' },
                  { id: 'saved-answer', role: 'assistant', content: 'Done.' },
                ]
              : [],
        },
      })
    })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/mothership/chat' && init?.method === 'POST') {
        state.postBodies.push(JSON.parse(String(init.body)))
        return new Promise<Response>(() => {})
      }
      if (url.includes('/api/mothership/chat/stream')) {
        return Response.json({ success: true, events: [], status: 'complete' })
      }
      return fetchStub(input, init)
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await act(async () => {
      void getResult().sendMessage('Answer lost')
    })
    await waitFor(() => state.postBodies.length === 1)

    admitted = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => !getResult().isSending)

    expect(state.postBodies).toHaveLength(1)
  })

  it('keeps re-attaching a long turn whose tails deliver events between separate network failures', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let tails = 0
      const history: MothershipChatHistory = {
        id: 'chat-long-turn',
        mode: 'agent',
        title: 'Long turn',
        messages: [],
        activeStreamId: null,
        resources: [],
      }
      mockRequestJson.mockImplementation(() =>
        Promise.resolve({
          chat: { ...history, activeStreamId: state.postBodies[0]?.userMessageId ?? null },
        })
      )
      state.postBehavior = 'accept'
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
        if (url.includes('batch=true')) {
          return Response.json({ success: true, events: [], status: 'streaming' })
        }
        tails++
        const streamId = state.postBodies[0]?.userMessageId ?? ''
        const event: MothershipStreamV1EventEnvelope = {
          v: 1,
          seq: tails,
          ts: new Date().toISOString(),
          type: 'text',
          stream: { streamId, cursor: String(tails) },
          payload: { channel: 'assistant', text: `part ${tails} ` },
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
            },
            pull(controller) {
              controller.error(new TypeError('network error'))
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } }
        )
      })
      const { getResult } = renderUseChatInChat(history.id, history)
      await act(async () => {
        void getResult().sendMessage('Keep going for hours')
      })
      const errors = new Set<string>()
      let seconds = 0
      for (; seconds < 600 && tails < 15; seconds++) {
        await act(async () => vi.advanceTimersByTimeAsync(1_000))
        const error = getResult().error
        if (error) errors.add(error.title)
      }

      expect(tails).toBeGreaterThanOrEqual(15)
      /* Each failure after a tail that delivered events retries at the base delay. */
      expect(seconds).toBeLessThan(60)
      expect([...errors]).toEqual([])
      expect(getResult().isSending).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rebuilds the turn from an empty response when a reconnect is re-synced from the log, and stays on the log', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let tails = 0
      const streamUrls: string[] = []
      const history: MothershipChatHistory = {
        id: 'chat-log-resync',
        mode: 'agent',
        title: 'Log re-sync',
        messages: [],
        activeStreamId: null,
        resources: [],
      }
      mockRequestJson.mockImplementation(() =>
        Promise.resolve({
          chat: { ...history, activeStreamId: state.postBodies[0]?.userMessageId ?? null },
        })
      )
      state.postBehavior = 'accept'
      const frame = (streamId: string, seq: number, text: string) =>
        `data: ${JSON.stringify({
          v: 1,
          seq,
          ts: new Date().toISOString(),
          type: 'text',
          stream: { streamId, cursor: String(seq) },
          payload: { channel: 'assistant', text },
        } satisfies MothershipStreamV1EventEnvelope)}\n\n`
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
        streamUrls.push(url)
        if (url.includes('batch=true')) {
          return Response.json({ success: true, events: [], status: 'streaming' })
        }
        tails++
        const streamId = state.postBodies[0]?.userMessageId ?? ''
        if (tails === 1) {
          return new Response([1, 2, 3].map((seq) => frame(streamId, seq, 'stale ')).join(''), {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }
        return new Response(frame(streamId, 1, 'Full response.'), {
          headers: {
            'Content-Type': 'text/event-stream',
            [MOTHERSHIP_STREAM_REPLAY_HEADER]: 'log',
          },
        })
      })
      const { getResult } = renderUseChatInChat(history.id, history)
      await act(async () => {
        void getResult().sendMessage('Pick up where it left off')
      })
      for (let second = 0; second < 10 && tails < 3; second++) {
        await act(async () => vi.advanceTimersByTimeAsync(1_000))
      }

      const answer = getResult().messages.find((message) => message.role === 'assistant')
      expect(tails).toBeGreaterThanOrEqual(3)
      expect(answer?.content).toBe('Full response.')
      const logResyncTail = streamUrls.findIndex(
        (url) => url.includes('after=3') && !url.includes('batch=true')
      )
      const afterLogResync = streamUrls.slice(logResyncTail + 1)
      expect(afterLogResync.length).toBeGreaterThan(0)
      expect(afterLogResync.every((url) => url.includes('source=log'))).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends a queued correction after stopping with more than 10 MiB of tool input', async () => {
    state.postBehavior = 'tool'
    state.toolInputPadding = 'x'.repeat(11 * 1024 * 1024)
    const { getResult } = renderUseChatInChat('chat-a')
    await act(async () => {
      void getResult().sendMessage('Start working')
    })
    await waitFor(() =>
      expect(
        getResult().messages.some((message) =>
          message.contentBlocks?.some((block) => block.toolCall?.id === 'this-chat-tool')
        )
      ).toBe(true)
    )
    state.postBehavior = 'hang'
    await act(async () => {
      await getResult().sendMessage('Use the correction')
      void getResult().sendNow()
    })
    await waitFor(() => expect(state.postBodies).toHaveLength(2))
    expect(state.postBodies[1].message).toBe('Use the correction')
    expect(state.stopBodies).toHaveLength(1)
    expect(state.stopBodies[0]).not.toHaveProperty('content')
    expect(state.stopBodies[0]).not.toHaveProperty('contentBlocks')
    expect(new TextEncoder().encode(JSON.stringify(state.stopBodies[0])).length).toBeLessThan(1024)
    expect(allQueuedMessages()).toHaveLength(0)
    expect(getResult().error).toBeNull()
  })

  it.each([false, true])(
    'owns an early abort failure while partial persistence is pending (retry fails: %s)',
    async (retryFails) => {
      state.postBehavior = 'task'
      let releasePersistence = () => {}
      const persistenceGate = new Promise<void>((resolve) => {
        releasePersistence = resolve
      })
      let persistenceStarted = false
      let abortAttempts = 0
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input)
        if (url.includes('/api/mothership/chat/abort')) {
          abortAttempts += 1
          if (abortAttempts === 1 || retryFails) {
            return Response.json({ error: 'Stop service unavailable' }, { status: 503 })
          }
        }
        if (url.includes('/api/mothership/chat/stop')) {
          persistenceStarted = true
          await persistenceGate
        }
        return fetchStub(input, init)
      })
      const { getResult } = renderUseChatInChat('chat-a')
      await act(async () => {
        void getResult().sendMessage('watch the invoice run')
      })
      await waitFor(() =>
        getResult().messages.some((message) =>
          message.contentBlocks?.some((block) => block.type === 'task')
        )
      )
      let stopOutcome: 'pending' | 'settled' = 'pending'
      let stopping: Promise<void> = Promise.resolve()
      await act(async () => {
        stopping = getResult()
          .stopGeneration()
          .then(() => {
            stopOutcome = 'settled'
          })
      })
      try {
        await waitFor(() => persistenceStarted && abortAttempts === 1)
        await act(async () => {
          await sleep(20)
        })
        expect(stopOutcome).toBe('pending')
      } finally {
        await act(async () => {
          releasePersistence()
          await stopping
        })
      }
      expect(abortAttempts).toBe(2)
      /** A failed Stop is reported as the chat's error; the caller's promise never rejects. */
      expect(stopOutcome).toBe('settled')
      expect(getResult().error).toEqual(
        retryFails ? { title: "Couldn't stop previous response" } : null
      )
    }
  )

  it.each([
    [false, 'send-now'],
    [true, 'send-now'],
    [false, 'during-stop'],
    [true, 'during-stop'],
  ] as const)(
    'keeps a queued correction behind Stop settlement (retry settles: %s, mode: %s)',
    async (retrySettles, mode) => {
      state.postBehavior = 'task'
      state.abortSettlements = [false, retrySettles]
      let releasePersistence = () => {}
      const persistenceGate = new Promise<void>((resolve) => {
        releasePersistence = resolve
      })
      let persistenceStarted = false
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input)
        if (url.includes('/api/mothership/chat/stop')) {
          persistenceStarted = true
          await persistenceGate
        }
        return fetchStub(input, init)
      })
      const { getResult, unmount } = renderUseChatInChat('chat-a')
      await act(async () => {
        void getResult().sendMessage('watch the invoice run')
      })
      await waitFor(() =>
        getResult().messages.some((message) =>
          message.contentBlocks?.some((block) => block.type === 'task')
        )
      )
      let sending: Promise<void> = Promise.resolve()
      if (mode === 'during-stop') {
        await act(async () => {
          sending = getResult()
            .stopGeneration()
            .catch(() => {})
        })
      }
      await act(async () => {
        await getResult().sendMessage('inspect the second invoice instead')
      })
      const pendingHandoff = readQueuedSendHandoffState()
      const queued =
        allQueuedMessages()[0] ??
        (pendingHandoff ? { id: pendingHandoff.id, content: pendingHandoff.message } : undefined)
      expect(queued?.content).toBe('inspect the second invoice instead')
      if (!queued) throw new Error('The queued correction is missing')
      state.postBehavior = 'hang'
      if (mode === 'send-now') {
        await act(async () => {
          sending = getResult().sendNow(queued.id)
        })
      }
      try {
        await waitFor(() => persistenceStarted && state.abortBodies.length === 1)
        expect(state.postBodies).toHaveLength(1)
      } finally {
        await act(async () => {
          releasePersistence()
        })
      }
      if (retrySettles) {
        await waitFor(() => state.postBodies.length === 2)
        expect(state.postBodies[1].message).toBe('inspect the second invoice instead')
        expect(allQueuedMessages()).toHaveLength(0)
      } else {
        await act(async () => {
          await sending
        })
        /** The user's own Send now waits on them; a message the drain sent behind the Stop retries. */
        const waitsForUser = mode === 'send-now'
        await waitFor(() =>
          allQueuedMessages().some((message) =>
            waitsForUser ? message.hold === 'user' : message.retry !== undefined
          )
        )
        expect(state.postBodies).toHaveLength(1)
        expect(allQueuedMessages()).toEqual([
          expect.objectContaining({ id: queued.id, content: queued.content }),
        ])
        expect(getResult().error).toEqual({
          title: "Couldn't stop previous response",
          description: 'The previous response is still stopping',
        })
        const failed = allQueuedMessages()[0]
        expect(failed).toMatchObject({
          ...(waitsForUser ? { hold: 'user' } : { retry: expect.any(Object) }),
          queuedSendHandoff: {
            stopRequired: true,
            supersededStreamId: state.postBodies[0].userMessageId,
          },
        })
        const stored = window.sessionStorage.getItem('mothership-queue')
        expect(stored).not.toBeNull()
        await act(async () => {
          unmount()
          useMothershipQueueStore.setState({ queues: {}, editing: {} })
          window.sessionStorage.setItem('mothership-queue', stored ?? '')
          await useMothershipQueueStore.persist.rehydrate()
        })
        const recovered = renderUseChatInChat('chat-a')
        await act(async () => {
          await sleep(20)
        })
        expect(state.postBodies).toHaveLength(1)
        expect(allQueuedMessages()[0]).toEqual(failed)
        state.abortSettlements = [false]
        await act(async () => {
          await recovered.getResult().sendNow(queued.id)
        })
        expect(state.postBodies).toHaveLength(1)
        expect(state.abortBodies).toHaveLength(3)
        expect(state.abortBodies[2]).toEqual(state.abortBodies[0])
        state.abortSettlements = [true]
        await act(async () => {
          void recovered.getResult().sendNow(queued.id)
        })
        await waitFor(() => state.postBodies.length === 2)
        expect(state.postBodies[1]).toMatchObject({
          message: queued.content,
          userMessageId: failed.resumeUserMessageId,
        })
        expect(state.abortBodies).toHaveLength(4)
        expect(state.abortBodies[3]).toEqual(state.abortBodies[0])
        expect(allQueuedMessages()).toHaveLength(0)
      }
      expect(state.abortBodies).toHaveLength(retrySettles ? 2 : 4)
    }
  )

  it('retains the handoff if the surface unmounts before Stop settles', async () => {
    state.postBehavior = 'task'
    state.abortSettlements = [false, false]
    let releasePersistence = () => {}
    const persistenceGate = new Promise<void>((resolve) => {
      releasePersistence = resolve
    })
    let persistenceStarted = false
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.includes('/api/mothership/chat/stop')) {
        persistenceStarted = true
        await persistenceGate
      }
      return fetchStub(input, init)
    })
    const { getResult, unmount } = renderUseChatInChat('chat-a')
    await act(async () => {
      void getResult().sendMessage('watch the invoice run')
    })
    await waitFor(() =>
      getResult().messages.some((message) =>
        message.contentBlocks?.some((block) => block.type === 'task')
      )
    )
    await act(async () => {
      await getResult().sendMessage('inspect the second invoice instead')
    })
    const queued = allQueuedMessages()[0]
    let sending: Promise<void> = Promise.resolve()
    await act(async () => {
      sending = getResult().sendNow(queued.id)
    })
    await waitFor(() => persistenceStarted)
    const prepared = readQueuedSendHandoffState()
    await act(async () => {
      unmount()
      releasePersistence()
      await sending
    })
    expect(state.postBodies).toHaveLength(1)
    expect(readQueuedSendHandoffState()).toMatchObject({
      id: queued.id,
      message: queued.content,
      supersededStreamId: state.postBodies[0].userMessageId,
      userMessageId: prepared?.userMessageId,
      stopRequired: true,
    })
  })

  /**
   * A handoff stored before the flag existed cannot say whether its id was ever
   * sent, so it is checked against the chat's history before it goes out again.
   */
  it('checks a flagless stored handoff against history before resending it', async () => {
    const order: string[] = []
    const history: MothershipChatHistory = {
      id: 'chat-a',
      mode: 'agent',
      title: 'Invoice inspection',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => {
      order.push('history')
      return Promise.resolve({ chat: history })
    })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.includes('/api/mothership/chat/abort')) {
        state.abortBodies.push(JSON.parse(String(init?.body)))
        return Response.json({ aborted: true, settled: true })
      }
      if (url === '/api/mothership/chat' && init?.method === 'POST') order.push('post')
      return fetchStub(input, init)
    })
    writeQueuedSendHandoffState({
      id: 'queued-correction',
      chatId: 'chat-a',
      workspaceId: 'ws-1',
      supersededStreamId: 'previous-response',
      userMessageId: 'prepared-correction-request',
      message: 'inspect the second invoice instead',
      stopRequired: true,
      requestedAt: Date.now(),
    })
    renderUseChatInChat('chat-a', history)
    await waitFor(() => state.postBodies.length === 1, 4_000)

    expect(state.postBodies[0].userMessageId).toBe('prepared-correction-request')
    expect(order.indexOf('history')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('history')).toBeLessThan(order.indexOf('post'))
  })

  it.each([false, undefined])(
    'holds a recovered send with lost context without weakening admission protection (%s)',
    async (admissionUnknown) => {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        }
      )
      writeQueuedSendHandoffState({
        id: 'queued-selection',
        chatId: 'chat-a',
        workspaceId: 'ws-1',
        supersededStreamId: 'previous-response',
        userMessageId: 'prepared-selection-request',
        message: 'Explain @Browser with @Docs',
        contexts: [
          { kind: 'docs', label: 'Docs' },
          {
            kind: 'browser_tab',
            tabId: 'tab-a',
            label: 'Browser',
            selection: { text: 'x'.repeat(100_001) },
          },
        ],
        stopRequired: true,
        admissionUnknown,
        requestedAt: Date.now(),
      })
      const history: MothershipChatHistory = {
        id: 'chat-a',
        title: 'Selection review',
        messages: [],
        activeStreamId: null,
        resources: [],
      }
      mockRequestJson.mockResolvedValue({ chat: history })
      const { getResult } = renderUseChatInChat('chat-a', history)
      await waitFor(() => readQueuedSendHandoffState() === null)
      expect(allQueuedMessages()).toEqual([
        expect.objectContaining({
          id: 'queued-selection',
          content: 'Explain @Browser with @Docs',
          contexts: [{ kind: 'docs', label: 'Docs' }],
          hold: 'user',
          hasUnavailableContexts: true,
          resumeUserMessageId: 'prepared-selection-request',
          admissionUnknown: admissionUnknown !== false,
        }),
      ])
      expect(document.body.textContent).toContain('Edit the message before sending')
      const notifications = () => document.querySelectorAll('[aria-label="Notifications"] li')
      expect(notifications()).toHaveLength(1)
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[aria-label="Dismiss notification"]')?.click()
      })
      await waitFor(() => notifications().length === 0)
      await act(async () => {
        void getResult().sendNow('queued-selection')
      })
      expect(state.abortBodies).toHaveLength(0)
      expect(state.postBodies).toHaveLength(0)
      expect(notifications()).toHaveLength(1)
      expect(notifications()[0].textContent).toContain('Edit the message before sending')
      await act(() => {
        void getResult().sendNow('queued-selection')
      })
      /* A repeated refusal restarts the one notice instead of stacking copies of it. */
      expect(notifications()).toHaveLength(1)

      await act(async () => {
        const edited = getResult().editQueuedMessage('queued-selection')
        if (admissionUnknown === false) {
          expect(edited?.content).toBe('Explain @Browser with @Docs')
          await getResult().sendMessage('Explain @Docs', undefined, [
            { kind: 'docs', label: 'Docs' },
          ])
        } else {
          expect(edited).toBeUndefined()
        }
      })
      if (admissionUnknown === false) {
        expect(document.body.textContent).toContain('Reattach it before sending.')
        await waitFor(() => state.postBodies.length === 1)
        expect(state.abortBodies).toEqual([
          { streamId: 'previous-response', workspaceId: 'ws-1', chatId: 'chat-a' },
        ])
        expect(state.postBodies[0]).toMatchObject({
          message: 'Explain @Docs',
          contexts: [{ kind: 'docs', label: 'Docs' }],
        })
        expect(state.postBodies[0].userMessageId).not.toBe('prepared-selection-request')
      } else {
        expect(allQueuedMessages()[0]).toMatchObject({
          resumeUserMessageId: 'prepared-selection-request',
          admissionUnknown: true,
        })
        expect(state.postBodies).toHaveLength(0)
      }
    }
  )

  it.each([false, true])(
    'the remounted handoff reader requires Stop settlement (settled: %s)',
    async (settled) => {
      let settleResponse = settled
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input)
        if (url.includes('/api/mothership/chat/abort')) {
          state.abortBodies.push(JSON.parse(String(init?.body)))
          return Response.json({ aborted: true, settled: settleResponse })
        }
        return fetchStub(input, init)
      })
      writeQueuedSendHandoffState({
        id: 'queued-correction',
        chatId: 'chat-a',
        workspaceId: 'ws-1',
        supersededStreamId: 'previous-response',
        userMessageId: 'prepared-correction-request',
        message: 'inspect the second invoice instead',
        requestMode: 'assistant',
        stopRequired: true,
        /** A fresh id still waiting on its Stop, as the hook records it. */
        admissionUnknown: false,
        requestedAt: Date.now(),
      })
      const { getResult } = renderUseChatInChat('chat-a', {
        id: 'chat-a',
        title: 'Invoice inspection',
        messages: [],
        activeStreamId: null,
        resources: [],
      })
      await waitFor(() => state.abortBodies.length > 0)
      if (settled) {
        await waitFor(() => state.postBodies.length === 1)
        expect(state.postBodies[0]).toMatchObject({
          userMessageId: 'prepared-correction-request',
          message: 'inspect the second invoice instead',
          mode: 'assistant',
        })
      } else {
        await act(async () => {
          await sleep(40)
        })
        expect(state.postBodies).toHaveLength(0)
        expect(getResult().error).toEqual({
          title: "Couldn't stop previous response",
          description: 'The previous response is still stopping',
        })
        expect(readQueuedSendHandoffState()).toBeNull()
        /** Recovered after a reload, it retries behind the Stop rather than waiting on the user. */
        expect(allQueuedMessages()).toEqual([
          expect.objectContaining({
            id: 'queued-correction',
            retry: expect.any(Object),
            resumeUserMessageId: 'prepared-correction-request',
            queuedSendHandoff: expect.objectContaining({
              supersededStreamId: 'previous-response',
              stopRequired: true,
            }),
          }),
        ])
      }
      expect(state.abortBodies).toEqual([
        { streamId: 'previous-response', workspaceId: 'ws-1', chatId: 'chat-a' },
      ])
      if (!settled) {
        settleResponse = true
        await act(async () => {
          void getResult().sendNow('queued-correction')
        })
        await waitFor(() => state.postBodies.length === 1)
        expect(state.postBodies[0]).toMatchObject({
          userMessageId: 'prepared-correction-request',
          message: 'inspect the second invoice instead',
        })
        expect(state.abortBodies).toHaveLength(2)
        expect(state.abortBodies[1]).toEqual(state.abortBodies[0])
      }
    }
  )

  it('binds a retried correction to the response being stopped now', async () => {
    useMothershipQueueStore.getState().enqueue('chat-a', {
      id: 'earlier-correction',
      content: 'inspect the second invoice instead',
      hold: 'user',
      resumeUserMessageId: 'prepared-correction',
      queuedSendHandoff: {
        id: 'earlier-correction',
        chatId: 'chat-a',
        supersededStreamId: 'earlier-response',
        stopRequired: true,
      },
    })
    state.postBehavior = 'task'
    const { getResult } = renderUseChatInChat('chat-a', {
      id: 'chat-a',
      title: 'Invoice inspection',
      messages: [],
      activeStreamId: null,
      resources: [],
    })
    await act(async () => {
      await getResult().sendMessage('inspect a different invoice first')
    })
    const newer = allQueuedMessages().find(
      (message) => message.content === 'inspect a different invoice first'
    )
    if (!newer) throw new Error('The newer request is missing')
    await act(async () => {
      void getResult().sendNow(newer.id)
    })
    await waitFor(() =>
      getResult().messages.some((message) =>
        message.contentBlocks?.some((block) => block.type === 'task')
      )
    )
    const newerStreamId = state.postBodies[0].userMessageId
    state.abortSettlements = [false, false]
    await act(async () => {
      await getResult().sendNow('earlier-correction')
    })
    expect(state.abortBodies[0]?.streamId).toBe(newerStreamId)
    expect(state.postBodies).toHaveLength(1)
    expect(allQueuedMessages()[0]).toMatchObject({
      hold: 'user',
      resumeUserMessageId: 'prepared-correction',
      queuedSendHandoff: {
        supersededStreamId: newerStreamId,
        stopRequired: true,
      },
    })
    state.abortSettlements = [false]
    await act(async () => {
      await getResult().sendNow('earlier-correction')
    })
    expect(state.postBodies).toHaveLength(1)
    expect(state.abortBodies[2]?.streamId).toBe(newerStreamId)
    state.abortSettlements = [true]
    state.postBehavior = 'hang'
    await act(async () => {
      void getResult().sendNow('earlier-correction')
    })
    await waitFor(() => state.postBodies.length === 2)
    expect(state.postBodies[1]).toMatchObject({
      message: 'inspect the second invoice instead',
      userMessageId: 'prepared-correction',
    })
    expect(state.abortBodies[3]?.streamId).toBe(newerStreamId)
  })

  it('does not certify an unsettled Stop before the chat ID arrives', async () => {
    state.abortSettlements = [false, false]
    const { getResult } = renderUseChat()
    await act(async () => {
      void getResult().sendMessage('inspect the workspace')
    })
    await waitFor(() => state.postBodies.length === 1)
    await act(async () => {
      await getResult().stopGeneration()
    })
    expect(getResult().error).toEqual({
      title: "Couldn't stop previous response",
      description: 'The previous response is still stopping',
    })
    expect(state.abortBodies).toHaveLength(2)
    expect(state.abortBodies[0]).toEqual({
      streamId: state.postBodies[0].userMessageId,
      workspaceId: 'ws-1',
    })
    expect(state.abortBodies[1]).toEqual({ ...state.abortBodies[0], chatId: DEDUPED_CHAT_ID })
  })

  it('retries unsettled chatless Stop with the same scoped identity and accepts settlement', async () => {
    state.abortSettlements = [false, true]
    const { getResult } = renderUseChat()
    await act(async () => {
      void getResult().sendMessage('inspect the workspace')
    })
    await waitFor(() => state.postBodies.length === 1)
    await act(async () => {
      await getResult().stopGeneration()
    })
    expect(state.abortBodies).toHaveLength(2)
    expect(state.abortBodies[1]).toEqual({ ...state.abortBodies[0], chatId: DEDUPED_CHAT_ID })
    expect(state.abortBodies[0]).not.toHaveProperty('chatId')
  })

  /**
   * The first POST on the new-chat surface reaches the server, which admits it,
   * but its answer never arrives. A resend under that id gets the server's
   * dedupe answer naming the chat it opened; any other POST opens a turn in
   * that chat. Until the remount, the abort endpoint and the stream lookup
   * fail, as they would for a Stop that cannot reach the server.
   */
  function stubFirstPostPendingThenAdmitted() {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/mothership/chat' && init?.method === 'POST') {
        state.postBodies.push(JSON.parse(String(init.body)))
        if (state.postBodies.length === 1) {
          return new Promise<Response>((_, reject) => {
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true,
            })
          })
        }
        const firstId = state.postBodies[0].userMessageId
        if (state.postBodies.at(-1)?.userMessageId === firstId) {
          return Response.json(
            {
              error: 'This message was already sent.',
              activeStreamId: firstId,
              chatId: DEDUPED_CHAT_ID,
            },
            { status: 409 }
          )
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.close()
            },
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'text/event-stream',
              'x-mothership-chat-id': DEDUPED_CHAT_ID,
            },
          }
        )
      }
      if (url.includes('/api/mothership/chat/abort')) {
        state.abortBodies.push(JSON.parse(String(init?.body)))
        return Response.json({ error: 'Internal error' }, { status: 500 })
      }
      if (url.includes('/api/mothership/chat/stream') && state.postBodies.length === 1) {
        return Response.json({ error: 'Internal error' }, { status: 500 })
      }
      return fetchStub(input, init)
    })
  }

  /**
   * A follow-up typed on the new-chat surface while the first message waits for
   * the server is queued behind it. If the surface remounts then, the first
   * message is withdrawn and both must reach the next mount in the order they
   * were written: the first message (under its own id), then the follow-up.
   */
  it('sends a withdrawn first message before its follow-up when the new-chat surface remounts', async () => {
    stubFirstPostPendingThenAdmitted()
    const first = renderHomeLikeSurface()
    await act(async () => {
      void first.getResult().sendMessage('inspect the workspace')
    })
    await waitFor(() => state.postBodies.length === 1)
    await act(async () => {
      void first.getResult().sendMessage('follow-up while admission pending')
    })
    await waitFor(() => allQueuedMessages().length === 1)
    first.unmount()
    /** Held first, as written: the server may already have it under its id. */
    expect(
      allQueuedMessages().map((message) => [message.content, message.admissionUnknown])
    ).toEqual([
      ['inspect the workspace', true],
      ['follow-up while admission pending', undefined],
    ])

    const second = renderHomeLikeSurface()
    await waitFor(() => state.postBodies.length >= 3, 4_000)
    await act(async () => {
      await sleep(300)
    })

    const afterRemount = state.postBodies.slice(1)
    expect(afterRemount.map((body) => body.message)).toEqual([
      'inspect the workspace',
      'follow-up while admission pending',
    ])
    expect(afterRemount[0].userMessageId).toBe(state.postBodies[0].userMessageId)
    expect(afterRemount[1].chatId).toBe(DEDUPED_CHAT_ID)
    expect(second.claimedByOwnListener()).toBe(0)
    expect(allQueuedMessages()).toHaveLength(0)
  })

  /**
   * A first message held at the queue head after a remount may already be a
   * turn on the server. Editing it would send different text under a new id,
   * a second message the user never meant to send.
   */
  it('does not let a withdrawn first message held at the queue head be edited', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-running-while-held',
      mode: 'agent',
      title: 'Held',
      messages: [],
      activeStreamId: 'turn-still-running',
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/mothership/chat/stream')) {
        if (String(input).includes('batch=true')) {
          return Response.json({ success: true, events: [], status: 'streaming' })
        }
        return new Response(new ReadableStream<Uint8Array>(), {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      }
      return fetchStub(input, init)
    })
    useMothershipQueueStore.getState().enqueue(history.id, {
      id: 'held-first',
      content: 'inspect the workspace',
      resumeUserMessageId: 'first-attempt',
      admissionUnknown: true,
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await waitFor(() => getResult().isSending)

    let edited: ReturnType<ReturnType<typeof useChat>['editQueuedMessage']>
    await act(async () => {
      edited = getResult().editQueuedMessage('held-first')
    })

    expect(edited).toBeUndefined()
    expect(getResult().editingQueuedId).toBeNull()
    expect(useMothershipQueueStore.getState().queues[history.id]?.[0]).toMatchObject({
      content: 'inspect the workspace',
      resumeUserMessageId: 'first-attempt',
    })
  })

  /** A chat with a turn running, so anything sent to it waits in its queue. */
  function renderBusyChat(id: string) {
    const history: MothershipChatHistory = {
      id,
      mode: 'agent',
      title: 'Busy',
      messages: [],
      activeStreamId: 'turn-still-running',
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/mothership/chat/stream')) {
        if (String(input).includes('batch=true')) {
          return Response.json({ success: true, events: [], status: 'streaming' })
        }
        return new Response(new ReadableStream<Uint8Array>(), {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      }
      return fetchStub(input, init)
    })
    return { history, ...renderUseChatInChat(id, history) }
  }

  /**
   * A send another surface withdrew arrives here under its original id, through
   * the send event or the stored handoff. Queued behind a running turn, it may
   * already be a turn on the server, so it can't be edited either.
   */
  it('does not let a withdrawn send handed to a busy chat be edited', async () => {
    const { history, getResult } = renderBusyChat('chat-busy-on-handoff')
    await waitFor(() => getResult().isSending)
    await act(async () => {
      await getResult().sendMessage('handed over from another surface', undefined, undefined, {
        resumeUserMessageId: 'withdrawn-attempt',
      })
    })
    const queued = useMothershipQueueStore.getState().queues[history.id]?.[0]
    expect(queued?.resumeUserMessageId).toBe('withdrawn-attempt')

    let edited: ReturnType<ReturnType<typeof useChat>['editQueuedMessage']>
    await act(async () => {
      edited = getResult().editQueuedMessage(queued?.id ?? '')
    })

    expect(edited).toBeUndefined()
    expect(getResult().editingQueuedId).toBeNull()
  })

  /** A follow-up whose dispatch got no answer may have reached the server too. */
  it('does not let a queued follow-up be edited after its send got no answer', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-follow-up-unanswered',
      mode: 'agent',
      title: 'Unanswered',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/mothership/chat' && init?.method === 'POST') {
        state.postBodies.push(JSON.parse(String(init.body)))
        throw new TypeError('Failed to fetch')
      }
      return fetchStub(input, init)
    })
    useMothershipQueueStore
      .getState()
      .enqueue(history.id, { id: 'follow-up', content: 'and the second invoice' })
    const { getResult } = renderUseChatInChat(history.id, history)
    await waitFor(
      () =>
        useMothershipQueueStore.getState().queues[history.id]?.[0]?.resumeUserMessageId !==
        undefined
    )

    let edited: ReturnType<ReturnType<typeof useChat>['editQueuedMessage']>
    await act(async () => {
      edited = getResult().editQueuedMessage('follow-up')
    })

    expect(edited).toBeUndefined()
    expect(useMothershipQueueStore.getState().queues[history.id]?.[0]).toMatchObject({
      content: 'and the second invoice',
      resumeUserMessageId: state.postBodies[0].userMessageId,
    })
  })

  /**
   * Send-now on a resumed message whose Stop of the running turn does not
   * settle sends nothing. That says nothing about the earlier attempt the
   * message resumes, so it must stay uneditable.
   */
  /**
   * A message held for the network that the user then sends by hand, over a turn
   * whose Stop does not settle, goes back waiting for the user. The hold it had
   * before must not outlive that: the browser coming online must not send it.
   */
  it('keeps a Send-now whose Stop failed waiting for the user when the browser comes online', async () => {
    state.abortSettlements = [false, false, false, false]
    const { getResult } = renderUseChatInChat('chat-a')
    await act(async () => {
      void getResult().sendMessage('Original request')
    })
    await waitFor(() => state.postBodies.length === 1 && getResult().isSending)
    useMothershipQueueStore.getState().enqueue('chat-a', {
      id: 'held-offline',
      content: 'written while offline',
      resumeUserMessageId: 'offline-attempt',
      admissionUnknown: true,
      hold: 'online',
    })

    await act(async () => {
      await getResult()
        .sendNow('held-offline')
        .catch(() => {})
      await sleep(200)
    })
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await sleep(100)
    })

    expect(state.postBodies).toHaveLength(1)
    const queued = useMothershipQueueStore.getState().queues['chat-a']?.[0]
    expect(queued).toMatchObject({ id: 'held-offline', hold: 'user' })
  })

  it('keeps a resumed message uneditable when its Send-now Stop does not settle', async () => {
    state.abortSettlements = [false, false, false, false]
    const { getResult } = renderUseChatInChat('chat-a')
    await act(async () => {
      void getResult().sendMessage('Original request')
    })
    await waitFor(() => state.postBodies.length === 1 && getResult().isSending)
    await act(async () => {
      await getResult().sendMessage('handed over from another surface', undefined, undefined, {
        resumeUserMessageId: 'withdrawn-attempt',
      })
    })
    await waitFor(() => useMothershipQueueStore.getState().queues['chat-a']?.length === 1)

    await act(async () => {
      await getResult()
        .sendNow()
        .catch(() => {})
      await sleep(200)
    })
    const queued = useMothershipQueueStore.getState().queues['chat-a']?.[0]
    let edited: ReturnType<ReturnType<typeof useChat>['editQueuedMessage']>
    await act(async () => {
      edited = getResult().editQueuedMessage(queued?.id ?? '')
    })

    expect(state.postBodies).toHaveLength(1)
    expect(queued).toMatchObject({
      content: 'handed over from another surface',
      resumeUserMessageId: 'withdrawn-attempt',
      admissionUnknown: true,
    })
    expect(edited).toBeUndefined()
  })

  /**
   * A Send-now whose Stop settled has its POST out under the id its stored
   * handoff carries. Reloaded before the answer, the handoff comes back into the
   * queue; the server may already have admitted that id, so the restored entry
   * must not be editable into a second message.
   */
  it.each([
    { stopRequired: false, admissionUnknown: true, editable: false },
    { stopRequired: true, admissionUnknown: false, editable: true },
  ])(
    'guards a Send-now restored from its stored handoff (possibly sent: $admissionUnknown)',
    async ({ stopRequired, admissionUnknown, editable }) => {
      const history: MothershipChatHistory = {
        id: 'chat-a',
        mode: 'agent',
        title: 'Restored handoff',
        messages: [],
        activeStreamId: null,
        resources: [],
      }
      let loadHistory: (() => void) | undefined
      mockRequestJson.mockImplementation(
        () =>
          new Promise((resolve) => {
            loadHistory = () => resolve({ chat: history })
          })
      )
      writeQueuedSendHandoffState({
        id: 'restored-send-now',
        chatId: 'chat-a',
        workspaceId: 'ws-1',
        supersededStreamId: 'previous-response',
        userMessageId: 'send-now-request',
        message: 'inspect the second invoice instead',
        ...(stopRequired ? { stopRequired: true } : {}),
        admissionUnknown,
        requestedAt: Date.now(),
      })
      const { getResult } = renderUseChatInChat('chat-a')
      /** The first moment a user could act on the restored entry, before dispatch. */
      const editAtRestore: Array<ReturnType<ReturnType<typeof useChat>['editQueuedMessage']>> = []
      let tried = false
      const unsubscribe = useMothershipQueueStore.subscribe((queueState) => {
        if (tried) return
        if (!queueState.queues['chat-a']?.some((message) => message.id === 'restored-send-now'))
          return
        /** Set first: opening the entry for editing writes the store and re-enters here. */
        tried = true
        editAtRestore.push(getResult().editQueuedMessage('restored-send-now'))
      })
      try {
        await waitFor(() => loadHistory !== undefined)
        await act(async () => {
          loadHistory?.()
          await sleep(50)
        })
        await waitFor(() => editAtRestore.length === 1)
      } finally {
        unsubscribe()
      }

      expect(editAtRestore[0] !== undefined).toBe(editable)
    }
  )

  /**
   * The id a Send-now stores is not always fresh: a re-queued message reuses its
   * earlier attempt's id, which may already be on the server. Reloaded while the
   * Stop is still pending, the restored entry must stay uneditable.
   */
  it('keeps a resumed Send-now uneditable when the page reloads before its Stop settles', async () => {
    const first = renderUseChatInChat('chat-a')
    await act(async () => {
      void first.getResult().sendMessage('Original request')
    })
    await waitFor(() => state.postBodies.length === 1 && first.getResult().isSending)
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      /** The Stop never settles before the reload. */
      if (String(input).includes('/api/mothership/chat/abort'))
        return new Promise<Response>(() => {})
      return fetchStub(input, init)
    })
    useMothershipQueueStore.getState().enqueue('chat-a', {
      id: 'resumed',
      content: 'sent earlier with no answer',
      resumeUserMessageId: 'unanswered-attempt',
      admissionUnknown: true,
    })
    await act(async () => {
      void first.getResult().sendNow('resumed')
    })
    await waitFor(() => readQueuedSendHandoffState()?.userMessageId === 'unanswered-attempt')
    first.unmount()

    /** After the reload: the previous turn is over and the stored handoff comes back. */
    const history: MothershipChatHistory = {
      id: 'chat-a',
      mode: 'agent',
      title: 'Reloaded',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    let loadHistory: (() => void) | undefined
    mockRequestJson.mockImplementation(
      () =>
        new Promise((resolve) => {
          loadHistory = () => resolve({ chat: history })
        })
    )
    const reloaded = renderUseChatInChat('chat-a')
    const editAtRestore: Array<ReturnType<ReturnType<typeof useChat>['editQueuedMessage']>> = []
    let tried = false
    const unsubscribe = useMothershipQueueStore.subscribe((queueState) => {
      if (tried) return
      const restored = queueState.queues['chat-a']?.find(
        (message) => message.content === 'sent earlier with no answer'
      )
      if (!restored) return
      tried = true
      editAtRestore.push(reloaded.getResult().editQueuedMessage(restored.id))
    })
    try {
      await waitFor(() => loadHistory !== undefined)
      await act(async () => {
        loadHistory?.()
        await sleep(50)
      })
      await waitFor(() => tried)
    } finally {
      unsubscribe()
    }

    expect(editAtRestore[0]).toBeUndefined()
  })

  /**
   * A send superseded at admission is answered like a duplicate, naming its own
   * id with no stream yet: another attempt holding that id may still admit it.
   * The message waits uneditable, then goes out again under the same id.
   */
  it('keeps a send answered as a duplicate with no stream uneditable, then retries it', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-superseded-send',
      mode: 'agent',
      title: 'Superseded',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/mothership/chat' && init?.method === 'POST') {
        state.postBodies.push(JSON.parse(String(init.body)))
        if (state.postBodies.length === 1) {
          return Response.json(
            {
              error: 'This message was already sent.',
              activeStreamId: state.postBodies[0].userMessageId,
            },
            { status: 409 }
          )
        }
        return emptySseResponse()
      }
      if (url.includes('/api/mothership/chat/stream') && state.postBodies.length === 1) {
        return Response.json({ error: 'Stream not found' }, { status: 404 })
      }
      return fetchStub(input, init)
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await act(async () => {
      await getResult().sendMessage('Superseded at admission')
    })
    const waiting = useMothershipQueueStore.getState().queues[history.id]?.[0]
    let edited: ReturnType<ReturnType<typeof useChat>['editQueuedMessage']>
    await act(async () => {
      edited = getResult().editQueuedMessage(waiting?.id ?? '')
    })

    expect(waiting?.admissionUnknown).toBe(true)
    expect(edited).toBeUndefined()
    await waitFor(() => state.postBodies.length === 2, 5_000)
    expect(state.postBodies[1].userMessageId).toBe(state.postBodies[0].userMessageId)
  })

  /**
   * A fresh-id Send-now is unsent while it waits on its Stop. Once its POST goes
   * out the server may hold it, even before the chat's history shows it, so a
   * reload with that POST unanswered must restore it uneditable.
   */
  it('keeps a fresh Send-now uneditable when the page reloads with its POST unanswered', async () => {
    const first = renderUseChatInChat('chat-a')
    await act(async () => {
      void first.getResult().sendMessage('Original request')
    })
    await waitFor(() => state.postBodies.length === 1 && first.getResult().isSending)
    await act(async () => {
      void first.getResult().sendMessage('Use the latest report')
    })
    await waitFor(() => useMothershipQueueStore.getState().queues['chat-a']?.length === 1)
    await act(async () => {
      void first.getResult().sendNow()
    })
    /** The Send-now POST is out, and held open. */
    await waitFor(() => state.postBodies.length === 2)
    const storedAtReload = readQueuedSendHandoffState()
    expect(storedAtReload?.userMessageId).toBe(state.postBodies[1].userMessageId)
    first.unmount()
    await act(async () => {
      await sleep(50)
    })
    /* A reload runs no cleanup: the queue comes back as the session saved it (the
       dispatched entry had left it) and the handoff as it was stored. */
    useMothershipQueueStore.getState().reset()
    if (storedAtReload) writeQueuedSendHandoffState(storedAtReload)

    const history: MothershipChatHistory = {
      id: 'chat-a',
      mode: 'agent',
      title: 'Reloaded',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    let loadHistory: (() => void) | undefined
    mockRequestJson.mockImplementation(
      () =>
        new Promise((resolve) => {
          loadHistory = () => resolve({ chat: history })
        })
    )
    const reloaded = renderUseChatInChat('chat-a')
    const editAtRestore: Array<ReturnType<ReturnType<typeof useChat>['editQueuedMessage']>> = []
    let tried = false
    const unsubscribe = useMothershipQueueStore.subscribe((queueState) => {
      if (tried) return
      const restored = queueState.queues['chat-a']?.find(
        (message) => message.content === 'Use the latest report'
      )
      if (!restored) return
      tried = true
      editAtRestore.push(reloaded.getResult().editQueuedMessage(restored.id))
    })
    try {
      await waitFor(() => loadHistory !== undefined)
      await act(async () => {
        loadHistory?.()
        await sleep(50)
      })
      await waitFor(() => tried)
    } finally {
      unsubscribe()
    }

    expect(editAtRestore[0]).toBeUndefined()
  })

  /**
   * A Send-now restored after a reload, whose earlier attempt is the very turn it
   * was stopping: its Stop and its resend share one id, and the server answers
   * the resend as a duplicate of that turn. That is not a refusal, so the message
   * must never come back editable.
   */
  it('never treats a conflict naming the resent id itself as a refusal', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-own-id',
      mode: 'agent',
      title: 'Own id',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    /** Neither the cache nor a fresh read shows the earlier attempt yet. */
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/mothership/chat/abort')) {
        state.abortBodies.push(JSON.parse(String(init?.body)))
        return Response.json({ aborted: true, settled: true })
      }
      if (url === '/api/mothership/chat' && init?.method === 'POST') {
        state.postBodies.push(JSON.parse(String(init.body)))
        return Response.json(
          { error: 'This message was already sent.', activeStreamId: 'earlier-attempt' },
          { status: 409 }
        )
      }
      if (url.includes('/api/mothership/chat/stream')) {
        if (url.includes('batch=true')) {
          return Response.json({ success: true, events: [], status: 'streaming' })
        }
        return new Response(new ReadableStream<Uint8Array>(), {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      }
      return fetchStub(input, init)
    })
    writeQueuedSendHandoffState({
      id: 'resumed',
      chatId: history.id,
      workspaceId: 'ws-1',
      supersededStreamId: 'earlier-attempt',
      userMessageId: 'earlier-attempt',
      message: 'sent earlier with no answer',
      stopRequired: true,
      admissionUnknown: true,
      requestedAt: Date.now(),
    })
    renderUseChatInChat(history.id, history)

    await waitFor(() => state.postBodies.length === 1)
    await act(async () => {
      await sleep(300)
    })

    expect(state.abortBodies.map((body) => body.streamId)).toEqual(['earlier-attempt'])
    expect(state.postBodies.map((body) => body.userMessageId)).toEqual(['earlier-attempt'])
    const requeued = useMothershipQueueStore
      .getState()
      .queues[history.id]?.find((message) => message.content === 'sent earlier with no answer')
    expect(requeued === undefined || requeued.admissionUnknown === true).toBe(true)
  })

  /**
   * A held message the server then refuses as busy is known not to be a turn
   * there: the server answers a retry of an admitted id as a duplicate, never
   * as busy. The user can edit it again.
   */
  it('lets a held message be edited again once the server refuses it as busy', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-held-then-refused',
      mode: 'agent',
      title: 'Refused',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/mothership/chat' && init?.method === 'POST') {
        state.postBodies.push(JSON.parse(String(init.body)))
        return Response.json(
          {
            error: 'A response is already in progress for this chat.',
            activeStreamId: 'turn-from-another-tab',
          },
          { status: 409 }
        )
      }
      if (url.includes('/api/mothership/chat/stream')) {
        if (url.includes('batch=true')) {
          return Response.json({ success: true, events: [], status: 'streaming' })
        }
        return new Response(new ReadableStream<Uint8Array>(), {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      }
      return fetchStub(input, init)
    })
    useMothershipQueueStore.getState().enqueue(history.id, {
      id: 'held-first',
      content: 'inspect the workspace',
      resumeUserMessageId: 'first-attempt',
      admissionUnknown: true,
    })
    const { getResult } = renderUseChatInChat(history.id, history)
    await waitFor(() => state.postBodies.length === 1)
    await waitFor(
      () => useMothershipQueueStore.getState().queues[history.id]?.[0]?.id === 'held-first'
    )

    let edited: ReturnType<ReturnType<typeof useChat>['editQueuedMessage']>
    await act(async () => {
      edited = getResult().editQueuedMessage('held-first')
    })

    expect(edited?.content).toBe('inspect the workspace')
    expect(getResult().editingQueuedId).toBe('held-first')
  })

  /**
   * After a Stop of the first message, only the follow-up was the user's
   * intent: the Stop's POST is left to the server, nothing withdraws it, and the
   * next mount sends just the follow-up, once.
   */
  it('sends only the follow-up after a failed Stop when the new-chat surface remounts', async () => {
    stubFirstPostPendingThenAdmitted()
    const first = renderHomeLikeSurface()
    await act(async () => {
      void first.getResult().sendMessage('inspect the workspace')
    })
    await waitFor(() => state.postBodies.length === 1)
    await act(async () => {
      void first
        .getResult()
        .stopGeneration()
        .catch(() => {})
      void first.getResult().sendMessage('Sent while the Stop was failing')
      await sleep(1_000)
    })
    first.unmount()

    renderHomeLikeSurface()
    await waitFor(() => state.postBodies.length >= 2, 4_000)
    await act(async () => {
      await sleep(500)
    })

    expect(state.postBodies.slice(1).map((body) => body.message)).toEqual([
      'Sent while the Stop was failing',
    ])
    expect(allQueuedMessages()).toHaveLength(0)
  })

  /**
   * Send-now on the new-chat surface stops the first message, which the Stop sees
   * admitted into a chat: the surface moves to that chat and its queue moves with
   * it. A busy refusal of the follow-up arriving after that must go back to the
   * chat's queue, where the surface shows and retries it, not to the dead
   * new-chat key it was dispatched from.
   */
  it('re-queues a Send-now refused as busy in the chat the new-chat surface moved to', async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (
        url === '/api/mothership/chat' &&
        init?.method === 'POST' &&
        state.postBodies.length > 0
      ) {
        state.postBodies.push(JSON.parse(String(init.body)))
        return Response.json(
          { error: 'A response is already in progress for this chat.' },
          { status: 409 }
        )
      }
      return fetchStub(input, init)
    })
    const { getResult } = renderUseChat()
    await act(async () => {
      void getResult().sendMessage('inspect the workspace')
    })
    await waitFor(() => state.postBodies.length === 1)
    await act(async () => {
      void getResult().sendMessage('Follow-up')
    })
    await waitFor(() => allQueuedMessages().length === 1)

    await act(async () => {
      void getResult()
        .sendNow()
        .catch(() => {})
    })
    await waitFor(() => state.postBodies.length === 2)
    /** The refusal goes back to a queue; the assertions below say which one. */
    await waitFor(() =>
      Object.values(useMothershipQueueStore.getState().queues).some((queue) =>
        queue.some((message) => message.content === 'Follow-up')
      )
    )

    const queues = useMothershipQueueStore.getState().queues
    expect(queues[DEDUPED_CHAT_ID]?.map((message) => message.content)).toEqual(['Follow-up'])
    expect(
      Object.entries(queues).filter(([key, queue]) => key.startsWith('pending::') && queue.length)
    ).toEqual([])
    expect(getResult().messageQueue.map((message) => message.content)).toEqual(['Follow-up'])
  })

  /**
   * Send-now reads the history before it stops the running turn. A message the
   * user removes during that read is no longer theirs to send, so the running
   * turn must not be stopped for it.
   */
  it('does not stop the running turn for a Send-now removed while its history is read', async () => {
    const { getResult } = renderUseChatInChat('chat-a')
    await act(async () => {
      void getResult().sendMessage('Original request')
    })
    await waitFor(() => state.postBodies.length === 1 && getResult().isSending)
    let answerHistory: (() => void) | undefined
    mockRequestJson.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerHistory = () =>
            resolve({
              chat: {
                id: 'chat-a',
                mode: 'agent',
                title: 'A',
                messages: [],
                activeStreamId: null,
                resources: [],
              },
            })
        })
    )
    useMothershipQueueStore.getState().enqueue('chat-a', {
      id: 'resumed',
      content: 'sent earlier with no answer',
      resumeUserMessageId: 'earlier-attempt',
      admissionUnknown: true,
    })

    await act(async () => {
      void getResult().sendNow('resumed')
    })
    await waitFor(() => answerHistory !== undefined)
    await act(async () => {
      getResult().removeFromQueue('resumed')
      answerHistory?.()
      await sleep(100)
    })

    expect(state.abortBodies).toHaveLength(0)
    expect(state.postBodies).toHaveLength(1)
    expect(getResult().isSending).toBe(true)
  })

  /**
   * The drain may already be reading the history for the message the user then
   * sends by hand. When the drain's read lands first it dispatches the message,
   * and Send-now must leave that dispatch alone rather than stop the turn it
   * just started.
   */
  it('does not stop the turn the drain started for a Send-now waiting on the same history read', async () => {
    const history: MothershipChatHistory = {
      id: 'chat-a',
      mode: 'agent',
      title: 'A',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    const answers: Array<() => void> = []
    mockRequestJson.mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push(() => resolve({ chat: history }))
        })
    )
    useMothershipQueueStore.getState().enqueue('chat-a', {
      id: 'resumed',
      content: 'sent earlier with no answer',
      resumeUserMessageId: 'earlier-attempt',
      admissionUnknown: true,
    })
    const { getResult } = renderUseChatInChat('chat-a', history)
    await waitFor(() => answers.length > 0)

    await act(async () => {
      void getResult().sendNow('resumed')
    })
    await act(async () => {
      for (const answer of answers) answer()
      await sleep(100)
    })

    expect(state.abortBodies).toHaveLength(0)
    expect(state.postBodies).toHaveLength(1)
    expect(state.postBodies[0]).toMatchObject({ userMessageId: 'earlier-attempt' })
    expect(getResult().isSending).toBe(true)
  })

  /**
   * A Send-now belongs to the chat it was pressed in. If the user moves to
   * another chat during its history read (which the move may cancel), the turn
   * running there is not the one it was meant to stop.
   */
  it("does not stop another chat's turn for a Send-now whose chat was left during its history read", async () => {
    const chat = (id: string): MothershipChatHistory => ({
      id,
      mode: 'agent',
      title: id,
      messages: [],
      activeStreamId: null,
      resources: [],
    })
    let answerHistory: (() => void) | undefined
    mockRequestJson.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerHistory = () => resolve({ chat: chat('chat-a') })
        })
    )
    useMothershipQueueStore.getState().enqueue('chat-a', {
      id: 'resumed',
      content: 'sent earlier with no answer',
      resumeUserMessageId: 'earlier-attempt',
      admissionUnknown: true,
      hold: 'user',
    })
    const { getResult, navigate } = renderUseChatInChat('chat-a', chat('chat-a'))
    await act(async () => {
      void getResult().sendNow('resumed')
    })
    await waitFor(() => answerHistory !== undefined)
    const answerChatA = answerHistory
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: chat('chat-b') }))

    navigate('chat-b', chat('chat-b'))
    await act(async () => {
      void getResult().sendMessage('Chat B request')
    })
    await waitFor(() => state.postBodies.length === 1)
    await act(async () => {
      answerChatA?.()
      await sleep(100)
    })

    expect(state.abortBodies).toHaveLength(0)
    expect(state.postBodies).toHaveLength(1)
    expect(getResult().isSending).toBe(true)
    expect(useMothershipQueueStore.getState().queues['chat-a']?.map((queued) => queued.id)).toEqual(
      ['resumed']
    )
  })

  /** A surface that unmounts during the read leaves the running turn to whoever owns it next. */
  it('does not stop the running turn for a Send-now whose surface unmounted during its history read', async () => {
    const { getResult, unmount } = renderUseChatInChat('chat-a')
    await act(async () => {
      void getResult().sendMessage('Original request')
    })
    await waitFor(() => state.postBodies.length === 1 && getResult().isSending)
    let answerHistory: (() => void) | undefined
    mockRequestJson.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerHistory = () =>
            resolve({
              chat: {
                id: 'chat-a',
                mode: 'agent',
                title: 'A',
                messages: [],
                activeStreamId: null,
                resources: [],
              },
            })
        })
    )
    useMothershipQueueStore.getState().enqueue('chat-a', {
      id: 'resumed',
      content: 'sent earlier with no answer',
      resumeUserMessageId: 'earlier-attempt',
      admissionUnknown: true,
    })
    await act(async () => {
      void getResult().sendNow('resumed')
    })
    await waitFor(() => answerHistory !== undefined)
    const abortsBeforeUnmount = state.abortBodies.length

    unmount()
    await act(async () => {
      answerHistory?.()
      await sleep(100)
    })

    expect(state.abortBodies).toHaveLength(abortsBeforeUnmount)
    expect(state.postBodies).toHaveLength(1)
  })

  /**
   * Send-now on a message that may already be a turn checks the chat's history
   * first, as the queue drain does: if the server shows the id accepted, the
   * message is already in the chat and sending it again could run a second turn.
   */
  it('drops a Send-now whose id the server already accepted instead of resending it', async () => {
    const cached: MothershipChatHistory = {
      id: 'chat-send-now-accepted',
      mode: 'agent',
      title: 'Accepted',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    const fresh: MothershipChatHistory = {
      ...cached,
      messages: [
        {
          id: 'earlier-attempt',
          role: 'user',
          content: 'sent earlier with no answer',
          timestamp: new Date().toISOString(),
        },
      ],
    }
    mockRequestJson.mockImplementation(() => Promise.resolve({ chat: fresh }))
    useMothershipQueueStore.getState().enqueue(cached.id, {
      id: 'resumed',
      content: 'sent earlier with no answer',
      resumeUserMessageId: 'earlier-attempt',
      admissionUnknown: true,
      hold: 'user',
    })
    const { getResult } = renderUseChatInChat(cached.id, cached)

    await act(async () => {
      void getResult().sendNow('resumed')
      await sleep(200)
    })

    expect(state.postBodies).toHaveLength(0)
    expect(useMothershipQueueStore.getState().queues[cached.id]).toBeUndefined()
  })

  it('stopping a chat preserves an unrelated manual workflow execution', async () => {
    const executionStore = useExecutionStore.getState()
    executionStore.setIsExecuting('manual-workflow', true)
    executionStore.setCurrentExecutionId('manual-workflow', 'manual-execution')
    executionStore.setActiveBlocks('manual-workflow', new Set(['manual-block']))
    const { getResult } = renderUseChat()
    await act(async () => {
      void getResult().sendMessage('inspect the workspace')
    })
    await waitFor(() => state.postBodies.length === 1)

    await act(async () => {
      await getResult().stopGeneration()
    })

    expect(useExecutionStore.getState().getWorkflowExecution('manual-workflow')).toMatchObject({
      isExecuting: true,
      currentExecutionId: 'manual-execution',
      activeBlockIds: new Set(['manual-block']),
    })
    expect(mockRequestJson).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: '/api/workflows/[id]/executions/[executionId]/cancel' }),
      expect.anything()
    )
  })

  it('keeps a cross-route handoff recoverable across a StrictMode double-mount', async () => {
    MothershipHandoffStorage.store({ message: 'investigate this failed run' }, 'ws-1')

    renderStrictModeHandoffConsumer()
    await waitFor(() => state.postBodies.length >= 1)

    // Something must still hold the message: the live event was claimed and it
    // is in flight again, or it is back in storage for the next mount.
    await waitFor(
      () =>
        window.localStorage.getItem('sim_mothership_handoff') !== null ||
        allQueuedMessages().length > 0 ||
        state.postBodies.length > 1
    )
  })

  it('delivers a withdrawn chatless send to a live replacement surface', async () => {
    const attachment = {
      id: 'file-1',
      key: 'uploads/file-1',
      filename: 'notes.txt',
      media_type: 'text/plain',
      size: 12,
    }
    const received: Array<{
      message: string
      fileAttachments?: unknown[]
      resumeUserMessageId?: string
    }> = []
    const claim = (event: Event) => {
      received.push((event as CustomEvent<(typeof received)[number]>).detail)
      event.preventDefault()
    }
    window.addEventListener('mothership-send-message', claim)

    try {
      const { getResult, unmount } = renderUseChat()
      await act(async () => {
        void getResult().sendMessage('hello from the palette', [attachment])
      })
      await waitFor(() => state.postBodies.length === 1)

      unmount()
      await waitFor(() => received.length === 1)

      expect(received[0].message).toBe('hello from the palette')
      expect(received[0].fileAttachments).toEqual([attachment])
      // Carried so the replacement retries as the same send, not a new one.
      expect(received[0].resumeUserMessageId).toBe(state.postBodies[0].userMessageId)
      expect(window.localStorage.getItem('sim_mothership_handoff')).toBeNull()
    } finally {
      window.removeEventListener('mothership-send-message', claim)
    }
  })

  it('re-persists a withdrawn chatless send as a handoff for the next mount', async () => {
    const attachment = {
      id: 'file-2',
      key: 'uploads/file-2',
      filename: 'report.pdf',
      media_type: 'application/pdf',
      size: 99,
    }
    const { getResult, unmount } = renderUseChat()

    await act(async () => {
      void getResult().sendMessage('hello from the palette', [attachment])
    })
    await waitFor(() => state.postBodies.length === 1)

    // An idle send goes straight out — it never occupies the queue.
    expect(allQueuedMessages()).toHaveLength(0)

    unmount()
    await waitFor(() => window.localStorage.getItem('sim_mothership_handoff') !== null)

    expect(allQueuedMessages()).toHaveLength(0)
    const handoff = MothershipHandoffStorage.consume('ws-1')
    expect(handoff?.message).toBe('hello from the palette')
    expect(handoff?.fileAttachments).toEqual([attachment])
    expect(handoff?.resumeUserMessageId).toBe(state.postBodies[0].userMessageId)
  })

  it('does not recover a send the server already answered', async () => {
    state.postBehavior = 'accept'
    const { getResult, unmount } = renderUseChat()

    await act(async () => {
      void getResult().sendMessage('already accepted')
    })
    await waitFor(() => state.postBodies.length === 1)

    unmount()
    await act(async () => {
      await sleep(50)
    })

    expect(allQueuedMessages()).toHaveLength(0)
    expect(MothershipHandoffStorage.consume('ws-1')).toBeNull()
  })

  /**
   * A departing surface's own listener must not claim the recovery event its
   * teardown emitted: claiming returns `true`, which suppresses the storage
   * fallback, and the message would be stranded exactly where this fix is meant
   * to save it.
   */
  it('does not let a departing surface claim its own recovery event', async () => {
    const surface = renderHomeLikeSurface()
    await act(async () => {
      void surface.getResult().sendMessage('must survive my own teardown')
    })
    await waitFor(() => state.postBodies.length === 1)

    surface.unmount()
    await waitFor(() => window.localStorage.getItem('sim_mothership_handoff') !== null)

    expect(surface.claimedByOwnListener()).toBe(0)
    expect(MothershipHandoffStorage.consume('ws-1')?.message).toBe('must survive my own teardown')
  })

  describe('retrying a withdrawn send', () => {
    /**
     * The whole point of carrying the id: the server sees one logical send, so
     * it deduplicates instead of opening a second chat and billing again.
     */
    it('reuses the original message id so the server can deduplicate', async () => {
      const { getResult, unmount } = renderUseChat()
      await act(async () => {
        void getResult().sendMessage('only bill me once')
      })
      await waitFor(() => state.postBodies.length === 1)
      unmount()
      await waitFor(() => window.localStorage.getItem('sim_mothership_handoff') !== null)

      const handoff = MothershipHandoffStorage.consume('ws-1')
      const replacement = renderUseChat()
      await act(async () => {
        void replacement.getResult().sendMessage(handoff?.message as string, undefined, undefined, {
          resumeUserMessageId: handoff?.resumeUserMessageId as string,
        })
      })
      await waitFor(() => state.postBodies.length === 2)

      expect(state.postBodies[1].userMessageId).toBe(state.postBodies[0].userMessageId)
    })

    /**
     * When the first attempt did reach the server, the retry comes back 409
     * naming the chat it opened. The client adopts that chat rather than
     * starting another turn.
     */
    it('adopts the chat a deduplicated retry names', async () => {
      state.postBehavior = 'deduped'
      const { getResult } = renderUseChat()

      await act(async () => {
        void getResult().sendMessage('this one already landed', undefined, undefined, {
          resumeUserMessageId: 'the-first-attempt',
        })
      })
      await waitFor(() => getResult().resolvedChatId === DEDUPED_CHAT_ID)

      expect(state.postBodies).toHaveLength(1)
      expect(state.postBodies[0].userMessageId).toBe('the-first-attempt')
    })
  })

  describe('a send the server never admitted', () => {
    const idleHistory = (id: string): MothershipChatHistory => ({
      id,
      mode: 'agent',
      title: 'Not admitted',
      messages: [],
      activeStreamId: null,
      resources: [],
    })

    /**
     * The POST fails at the network layer until the network is back, and the
     * stream it would have opened does not exist.
     */
    const network = { online: false, acceptedPosts: 0 }
    /**
     * By default the browser knows it is offline until the network is back; with
     * `browserStaysOnline` it reports itself online throughout, as when a
     * connection drops without the browser noticing.
     */
    function stubUnreachableSend({ browserStaysOnline = false } = {}) {
      network.online = false
      network.acceptedPosts = 0
      vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(
        () => browserStaysOnline || network.online
      )
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          if (network.online) {
            network.acceptedPosts++
            return emptySseResponse()
          }
          throw new TypeError('Failed to fetch')
        }
        if (url.includes('/api/mothership/chat/stream')) {
          return Response.json({ error: 'Stream not found' }, { status: 404 })
        }
        return fetchStub(input, init)
      })
    }

    /**
     * A follow-up typed while a direct send waits on its POST queues behind it.
     * If that send then fails it goes back to the queue ahead of the follow-up:
     * it was written first, and must still go out first.
     */
    it.each(['offline', 'blip', 'busy'] as const)(
      'keeps a failed direct send ahead of a follow-up queued during its POST (%s)',
      async (outcome) => {
        const history = idleHistory(`chat-requeue-order-${outcome}`)
        mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
        vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => outcome !== 'offline')
        let failFirstPost: (() => void) | undefined
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          if (url === '/api/mothership/chat' && init?.method === 'POST') {
            state.postBodies.push(JSON.parse(String(init.body)))
            return new Promise<Response>((resolve, reject) => {
              failFirstPost = () =>
                outcome === 'busy'
                  ? resolve(
                      Response.json(
                        { error: 'A response is already in progress for this chat.' },
                        { status: 409 }
                      )
                    )
                  : reject(new TypeError('Failed to fetch'))
            })
          }
          if (url.includes('/api/mothership/chat/stream')) {
            return Response.json({ error: 'Stream not found' }, { status: 404 })
          }
          return fetchStub(input, init)
        })
        const { getResult } = renderUseChatInChat(history.id, history)
        await act(async () => {
          void getResult().sendMessage('First, written before the follow-up')
        })
        await waitFor(() => failFirstPost !== undefined)
        await act(async () => {
          await getResult().sendMessage('Follow-up, written while the first was out')
        })
        await waitFor(
          () => (useMothershipQueueStore.getState().queues[history.id]?.length ?? 0) === 1
        )

        await act(async () => {
          failFirstPost?.()
          await sleep(100)
        })

        expect(
          (useMothershipQueueStore.getState().queues[history.id] ?? []).map(
            (message) => message.content
          )
        ).toEqual([
          'First, written before the follow-up',
          'Follow-up, written while the first was out',
        ])
        expect(state.postBodies).toHaveLength(1)
      }
    )

    it('holds a message sent while offline and sends it under the same id once back online', async () => {
      const history = idleHistory('chat-offline-send')
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      stubUnreachableSend()
      const { getResult } = renderUseChatInChat(history.id, history)

      await act(async () => {
        await getResult().sendMessage('Written while offline')
      })
      await waitFor(() => !getResult().isSending)

      const queued = useMothershipQueueStore.getState().queues[history.id] ?? []
      expect(queued.map((message) => message.content)).toEqual(['Written while offline'])
      expect(queued[0].hold).toBe('online')
      expect(queued[0].resumeUserMessageId).toBe(state.postBodies[0].userMessageId)
      expect(getResult().error).not.toBeNull()
      expect(state.postBodies).toHaveLength(1)

      network.online = true
      await act(async () => {
        window.dispatchEvent(new Event('online'))
      })
      await waitFor(() => state.postBodies.length === 2)

      expect(state.postBodies[1].message).toBe('Written while offline')
      expect(state.postBodies[1].userMessageId).toBe(state.postBodies[0].userMessageId)
    })

    /**
     * A connection can drop while the browser stays online (`ERR_NETWORK_CHANGED`
     * when an interface changes, a proxy that resets), so no `online` event follows
     * the failure. The message, and a follow-up sent behind it, must still go out.
     */
    it('sends a message whose POST failed while the browser stayed online', async () => {
      const history = idleHistory('chat-network-changed')
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      stubUnreachableSend({ browserStaysOnline: true })
      const { getResult } = renderUseChatInChat(history.id, history)

      await act(async () => {
        await getResult().sendMessage('Sent as the network changed')
      })
      network.online = true
      await act(async () => {
        await getResult().sendMessage('Sent after it')
      })
      await waitFor(() => network.acceptedPosts === 2, 5000)

      expect(state.postBodies.map((body) => body.message)).toEqual([
        'Sent as the network changed',
        'Sent as the network changed',
        'Sent after it',
      ])
      expect(state.postBodies[1].userMessageId).toBe(state.postBodies[0].userMessageId)
      expect(useMothershipQueueStore.getState().queues[history.id]).toBeUndefined()
    })

    /** Sim stays unreachable while the browser reports itself online: retried on a growing delay. */
    it('backs off retrying a send that keeps failing while the browser stays online', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      try {
        const history = idleHistory('chat-unreachable-online')
        mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
        stubUnreachableSend({ browserStaysOnline: true })
        const { getResult } = renderUseChatInChat(history.id, history)
        await act(async () => {
          void getResult().sendMessage('Sent while Sim is unreachable')
          await vi.advanceTimersByTimeAsync(50)
        })
        for (let second = 0; second < 60; second++) {
          await act(async () => vi.advanceTimersByTimeAsync(1_000))
        }

        /** 1, 2, 4, 8, 16 and 30 s apart (give or take a fifth): about six attempts in a minute. */
        expect(state.postBodies.length).toBeGreaterThan(2)
        expect(state.postBodies.length).toBeLessThanOrEqual(8)

        network.online = true
        for (let second = 0; second < 45; second++) {
          await act(async () => vi.advanceTimersByTimeAsync(1_000))
        }
        expect(network.acceptedPosts).toBe(1)
        expect(new Set(state.postBodies.map((body) => body.userMessageId)).size).toBe(1)
      } finally {
        vi.useRealTimers()
      }
    })

    /**
     * A retried send may already be a turn on the server, whichever path sent it.
     * Retrying must keep it uneditable, under the id the server deduplicates.
     */
    it.each(['a direct send', 'a queued dispatch'] as const)(
      'keeps %s retried while online uneditable under one id',
      async (path) => {
        const history = idleHistory(`chat-retried-online-${path.replace(/ /g, '-')}`)
        mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
        stubUnreachableSend({ browserStaysOnline: true })
        if (path === 'a queued dispatch') {
          useMothershipQueueStore
            .getState()
            .enqueue(history.id, { id: 'queued-retried', content: 'Retried while online' })
        }
        const { getResult } = renderUseChatInChat(history.id, history)
        if (path === 'a direct send') {
          await act(async () => {
            await getResult().sendMessage('Retried while online')
          })
        }
        await waitFor(() => state.postBodies.length >= 2, 5000)
        await waitFor(() => !getResult().isSending)

        const [queued] = useMothershipQueueStore.getState().queues[history.id] ?? []
        expect(queued).toMatchObject({ content: 'Retried while online', admissionUnknown: true })
        useMothershipQueueStore.getState().replaceAt(history.id, queued.id, {
          content: 'Edited after the retry',
          fileAttachments: undefined,
          contexts: undefined,
          requestMode: undefined,
          assistantSearch: undefined,
          assistantSearchLevel: undefined,
        })
        let edited: ReturnType<ReturnType<typeof useChat>['editQueuedMessage']>
        await act(async () => {
          edited = getResult().editQueuedMessage(queued.id)
        })

        expect(edited).toBeUndefined()
        expect(useMothershipQueueStore.getState().queues[history.id]?.[0]?.content).toBe(
          'Retried while online'
        )
        expect(new Set(state.postBodies.map((body) => body.userMessageId)).size).toBe(1)
      }
    )

    /**
     * Only the POST failing at the network layer is retried on a timer. An error
     * before it goes out (here, reading the desktop's capabilities) would fail the
     * same way each time, so the message is held for the user, as before.
     */
    it.each([
      ['an Error', Error],
      ['a TypeError', TypeError],
    ] as const)(
      'holds a send whose preparation threw %s instead of retrying it',
      async (_kind, ErrorType) => {
        const history = idleHistory(`chat-prepare-failed-${ErrorType.name}`)
        mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
        libDesktopMockFns.mockGetDesktopChatCapabilities.mockRejectedValueOnce(
          new ErrorType('preferences unavailable')
        )
        const { getResult } = renderUseChatInChat(history.id, history)

        await act(async () => {
          await getResult().sendMessage('Never prepared')
        })
        await act(async () => {
          await sleep(2500)
        })

        expect(libDesktopMockFns.mockGetDesktopChatCapabilities).toHaveBeenCalledTimes(1)
        expect(state.postBodies).toHaveLength(0)
        expect(useMothershipQueueStore.getState().queues[history.id]?.[0]).toMatchObject({
          content: 'Never prepared',
          hold: 'online',
        })
      }
    )

    /**
     * The POST was admitted but its answer lost, and the outage outlasted the
     * server's claim on the id, which then no longer deduplicates a resend. The
     * chat's history shows the turn, so the resend is dropped, whether it waited
     * on a timer (online) or for the `online` event (offline).
     */
    it.each([
      ['online', true],
      ['offline', false],
    ] as const)(
      'drops a resend the chat history shows was accepted, after an outage while %s',
      async (_state, browserStaysOnline) => {
        const history = idleHistory(`chat-admitted-answer-lost-${browserStaysOnline}`)
        mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
        stubUnreachableSend({ browserStaysOnline })
        const { getResult } = renderUseChatInChat(history.id, history)
        await act(async () => {
          await getResult().sendMessage('Admitted, answer lost')
        })
        const admittedId = state.postBodies[0].userMessageId
        mockRequestJson.mockImplementation(() =>
          Promise.resolve({
            chat: {
              ...history,
              messages: [
                { id: admittedId, role: 'user', content: 'Admitted, answer lost', timestamp: '' },
                { id: 'its-answer', role: 'assistant', content: 'Done.', timestamp: '' },
              ],
            },
          })
        )
        network.online = true
        /* Only a browser that went offline sees `online`; the event also makes
           React Query refetch the chat, which would drop the entry by itself. */
        if (!browserStaysOnline) {
          await act(async () => {
            window.dispatchEvent(new Event('online'))
          })
        }

        await waitFor(() => !useMothershipQueueStore.getState().queues[history.id], 5000)
        await act(async () => {
          await sleep(1500)
        })

        expect(state.postBodies).toHaveLength(1)
        expect(network.acceptedPosts).toBe(0)
      }
    )

    /** A history read that fails proves nothing, so the resend waits for one that works. */
    it('does not resend a message that may have been admitted while its chat history is unreadable', async () => {
      const history = idleHistory('chat-history-unreadable')
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      stubUnreachableSend({ browserStaysOnline: true })
      const { getResult } = renderUseChatInChat(history.id, history)
      await act(async () => {
        await getResult().sendMessage('Sent before the history broke')
      })
      mockRequestJson.mockImplementation(() => Promise.reject(new Error('Service unavailable')))
      network.online = true
      await act(async () => {
        await sleep(4000)
      })

      expect(state.postBodies).toHaveLength(1)
      expect(useMothershipQueueStore.getState().queues[history.id]?.[0]?.content).toBe(
        'Sent before the history broke'
      )

      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      await waitFor(() => network.acceptedPosts === 1, 20000)
      expect(new Set(state.postBodies.map((body) => body.userMessageId)).size).toBe(1)
    }, 30000)

    it('keeps a queued follow-up whose dispatch could not reach the server', async () => {
      const history = idleHistory('chat-offline-queue')
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      stubUnreachableSend()
      useMothershipQueueStore
        .getState()
        .enqueue(history.id, { id: 'queued-follow-up', content: 'Queued before the drop' })
      renderUseChatInChat(history.id, history)

      await waitFor(() => state.postBodies.length === 1)
      await waitFor(
        () => useMothershipQueueStore.getState().queues[history.id]?.[0]?.hold === 'online'
      )

      const queued = useMothershipQueueStore.getState().queues[history.id] ?? []
      expect(queued.map((message) => message.content)).toEqual(['Queued before the drop'])
      expect(queued[0].resumeUserMessageId).toBe(state.postBodies[0].userMessageId)
      expect(state.postBodies).toHaveLength(1)
    })

    /**
     * Another tab's turn holds the chat (this one missed its start). The server
     * refuses the send, naming that turn or, when its stream id is unreadable,
     * nothing. The message must go out exactly once, under its id, after that turn
     * ends: never rendered under the other turn's answer, never lost, never resent
     * while the turn still runs.
     */
    it.each([
      ['names', 'turn-from-another-tab'],
      ['does not name', undefined],
    ] as const)(
      'sends a message once, after the turn that held the chat ends, when the refusal %s it',
      async (_names, refusalStreamId) => {
        const history = idleHistory(`chat-busy-${refusalStreamId ?? 'unnamed'}`)
        let otherTurnRunning = true
        mockRequestJson.mockImplementation(() =>
          Promise.resolve({
            chat: {
              ...history,
              activeStreamId: otherTurnRunning ? 'turn-from-another-tab' : null,
            },
          })
        )
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          if (url === '/api/mothership/chat' && init?.method === 'POST') {
            state.postBodies.push(JSON.parse(String(init.body)))
            if (otherTurnRunning) {
              return Response.json(
                {
                  error: 'A response is already in progress for this chat.',
                  ...(refusalStreamId ? { activeStreamId: refusalStreamId } : {}),
                },
                { status: 409 }
              )
            }
            return emptySseResponse()
          }
          if (url.includes('/api/mothership/chat/stream')) {
            if (url.includes('batch=true')) {
              return Response.json({
                success: true,
                events: [],
                status: otherTurnRunning ? 'streaming' : 'complete',
              })
            }
            return emptySseResponse()
          }
          return fetchStub(input, init)
        })
        const { getResult } = renderUseChatInChat(history.id, history)

        await act(async () => {
          await getResult().sendMessage('Sent from the second tab')
        })
        await act(async () => {
          await sleep(1500)
        })
        expect(state.postBodies).toHaveLength(1)
        expect(useMothershipQueueStore.getState().queues[history.id]?.[0]?.content).toBe(
          'Sent from the second tab'
        )

        otherTurnRunning = false
        await waitFor(() => state.postBodies.length === 2, 5000)
        await act(async () => {
          await sleep(500)
        })

        expect(state.postBodies).toHaveLength(2)
        expect(state.postBodies[1].message).toBe('Sent from the second tab')
        expect(state.postBodies[1].userMessageId).toBe(state.postBodies[0].userMessageId)
      }
    )

    /**
     * A chatless surface keys its queue by mount, so a held first message would
     * be stranded by a reload or remount before the network returns. The next
     * chatless mount of the same surface adopts it.
     */
    it('carries a first message held offline over to the next new-chat surface', async () => {
      stubUnreachableSend()
      const first = renderUseChat()
      await act(async () => {
        await first.getResult().sendMessage('First message, sent offline')
      })
      await waitFor(() => allQueuedMessages().some((message) => message.hold === 'online'))
      first.unmount()

      const second = renderUseChat()
      await waitFor(() =>
        second
          .getResult()
          .messageQueue.some((message) => message.content === 'First message, sent offline')
      )

      network.online = true
      await act(async () => {
        window.dispatchEvent(new Event('online'))
      })
      await waitFor(() => network.acceptedPosts === 1)
      await act(async () => {
        await sleep(300)
      })

      expect(network.acceptedPosts).toBe(1)
      expect(new Set(state.postBodies.map((body) => body.userMessageId)).size).toBe(1)
      expect(state.postBodies.at(-1)?.message).toBe('First message, sent offline')
    })

    /**
     * Releasing held sends on mount must not bypass the queue's own rules: a
     * follow-up queued behind a turn that is still running (here, restored after a
     * reload) waits for that turn instead of being sent into a busy chat.
     */
    it('keeps a queued follow-up waiting on mount while the chat is still running', async () => {
      const history: MothershipChatHistory = {
        ...idleHistory('chat-still-running'),
        activeStreamId: 'turn-still-running',
      }
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          return emptySseResponse()
        }
        if (url.includes('/api/mothership/chat/stream')) {
          if (url.includes('batch=true')) {
            return Response.json({ success: true, events: [], status: 'streaming' })
          }
          return new Response(new ReadableStream<Uint8Array>(), {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }
        return fetchStub(input, init)
      })
      useMothershipQueueStore
        .getState()
        .enqueue(history.id, { id: 'queued-before-reload', content: 'Queued before the reload' })
      renderUseChatInChat(history.id)

      await act(async () => {
        await sleep(1000)
      })

      expect(state.postBodies).toHaveLength(0)
      expect(useMothershipQueueStore.getState().queues[history.id]?.[0]?.content).toBe(
        'Queued before the reload'
      )
    })

    /**
     * The browser can come back online while the failing POST is still pending,
     * so the release fires before the message is held. It must not then wait
     * for a release that already happened.
     */
    it('sends a message whose POST failed after the network had already returned', async () => {
      const history = idleHistory('chat-online-mid-send')
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      let failFirstPost: (() => void) | undefined
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          if (state.postBodies.length === 1) {
            return new Promise<Response>((_, reject) => {
              failFirstPost = () => reject(new TypeError('Failed to fetch'))
            })
          }
          return emptySseResponse()
        }
        if (url.includes('/api/mothership/chat/stream')) {
          return Response.json({ error: 'Stream not found' }, { status: 404 })
        }
        return fetchStub(input, init)
      })
      const { getResult } = renderUseChatInChat(history.id, history)
      await act(async () => {
        void getResult().sendMessage('Sent as the network came back')
      })
      await waitFor(() => failFirstPost !== undefined)

      await act(async () => {
        window.dispatchEvent(new Event('online'))
        failFirstPost?.()
      })
      await waitFor(() => state.postBodies.length === 2)

      expect(state.postBodies[1].message).toBe('Sent as the network came back')
      expect(state.postBodies[1].userMessageId).toBe(state.postBodies[0].userMessageId)
    })

    /** Switching chats while a queued send is failing must not drop it from its own chat. */
    it('keeps a queued send that failed after the user switched chats', async () => {
      const history = idleHistory('chat-left-mid-dispatch')
      const other = idleHistory('chat-switched-to')
      mockRequestJson.mockImplementation((_contract: AnyApiRouteContract, input: unknown) =>
        Promise.resolve({
          chat: JSON.stringify(input).includes(other.id) ? other : history,
        })
      )
      let failPost: (() => void) | undefined
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          return new Promise<Response>((_, reject) => {
            failPost = () => reject(new TypeError('Failed to fetch'))
          })
        }
        return fetchStub(input, init)
      })
      useMothershipQueueStore
        .getState()
        .enqueue(history.id, { id: 'queued-then-left', content: 'Sent as I switched chats' })
      const { navigate } = renderUseChatInChat(history.id, history)
      await waitFor(() => failPost !== undefined)

      navigate(other.id, other)
      await act(async () => {
        failPost?.()
        await sleep(100)
      })

      const queued = useMothershipQueueStore.getState().queues[history.id] ?? []
      expect(queued.map((message) => message.content)).toEqual(['Sent as I switched chats'])
      expect(queued[0].resumeUserMessageId).toBe(state.postBodies[0].userMessageId)
    })

    /**
     * A send can wait on the chat lock while the user switches chats. The switch
     * detaches the view but leaves the POST running, so the busy refusal that
     * answers it must still put the message back in its own chat's queue.
     */
    it.each(['direct', 'queued'] as const)(
      'keeps a %s send refused as busy after the user switched chats',
      async (origin) => {
        const history = idleHistory(`chat-busy-after-switch-${origin}`)
        const other = idleHistory(`chat-switched-to-during-lock-${origin}`)
        mockRequestJson.mockImplementation((_contract: AnyApiRouteContract, input: unknown) =>
          Promise.resolve({
            chat: JSON.stringify(input).includes(other.id) ? other : history,
          })
        )
        let answerPost: (() => void) | undefined
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) === '/api/mothership/chat' && init?.method === 'POST') {
            state.postBodies.push(JSON.parse(String(init.body)))
            return new Promise<Response>((resolve) => {
              answerPost = () =>
                resolve(
                  Response.json(
                    {
                      error: 'A response is already in progress for this chat.',
                      activeStreamId: 'turn-from-another-tab',
                    },
                    { status: 409 }
                  )
                )
            })
          }
          if (String(input).includes('/api/mothership/chat/stream')) {
            return new Response(new ReadableStream<Uint8Array>(), {
              headers: { 'Content-Type': 'text/event-stream' },
            })
          }
          return fetchStub(input, init)
        })
        if (origin === 'queued') {
          useMothershipQueueStore
            .getState()
            .enqueue(history.id, { id: 'queued-on-lock', content: 'Waiting on the lock' })
        }
        const { getResult, navigate } = renderUseChatInChat(history.id, history)
        if (origin === 'direct') {
          await act(async () => {
            void getResult().sendMessage('Waiting on the lock')
          })
        }
        await waitFor(() => answerPost !== undefined)

        navigate(other.id, other)
        await act(async () => {
          answerPost?.()
          await sleep(300)
        })

        const queued = useMothershipQueueStore.getState().queues[history.id] ?? []
        expect(queued.map((message) => message.content)).toEqual(['Waiting on the lock'])
        expect(queued[0].resumeUserMessageId).toBe(state.postBodies[0].userMessageId)
        expect(useMothershipQueueStore.getState().queues[other.id]).toBeUndefined()
        expect(state.postBodies).toHaveLength(1)
      }
    )

    /** A chat deleted while its queued send was failing must not get that send back. */
    it('does not recreate the queue of a chat deleted while its queued send was failing', async () => {
      const history = idleHistory('chat-deleted-mid-dispatch')
      const other = idleHistory('chat-open-after-delete')
      mockRequestJson.mockImplementation((_contract: AnyApiRouteContract, input: unknown) =>
        Promise.resolve({
          chat: JSON.stringify(input).includes(other.id) ? other : history,
        })
      )
      let failPost: (() => void) | undefined
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          return new Promise<Response>((_, reject) => {
            failPost = () => reject(new TypeError('Failed to fetch'))
          })
        }
        return fetchStub(input, init)
      })
      useMothershipQueueStore
        .getState()
        .enqueue(history.id, { id: 'queued-then-deleted', content: 'In a chat I deleted' })
      const { navigate } = renderUseChatInChat(history.id, history)
      await waitFor(() => failPost !== undefined)

      navigate(other.id, other)
      useMothershipQueueStore.getState().clearChat(history.id)
      await act(async () => {
        failPost?.()
        await sleep(100)
      })

      expect(useMothershipQueueStore.getState().queues[history.id]).toBeUndefined()
    })

    /**
     * A direct send to a chat that is deleted while its POST is failing must not
     * bring the chat's queue back: nothing would show the message, and it would
     * go out by itself if the chat were ever restored.
     */
    it.each(['unreachable', 'busy'] as const)(
      'does not recreate a deleted chat through a %s direct send',
      async (outcome) => {
        const history = idleHistory(`chat-deleted-direct-${outcome}`)
        mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
        let answerPost: (() => void) | undefined
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) === '/api/mothership/chat' && init?.method === 'POST') {
            state.postBodies.push(JSON.parse(String(init.body)))
            return new Promise<Response>((resolve, reject) => {
              answerPost = () =>
                outcome === 'unreachable'
                  ? reject(new TypeError('Failed to fetch'))
                  : resolve(
                      Response.json(
                        { error: 'A response is already in progress for this chat.' },
                        { status: 409 }
                      )
                    )
            })
          }
          if (String(input).includes('/api/mothership/chat/stream')) {
            return Response.json({ error: 'Stream not found' }, { status: 404 })
          }
          return fetchStub(input, init)
        })
        const { getResult } = renderUseChatInChat(history.id, history)
        await act(async () => {
          void getResult().sendMessage('Sent to a chat I then deleted')
        })
        await waitFor(() => answerPost !== undefined)

        useMothershipQueueStore.getState().clearChat(history.id)
        /** The server no longer returns a deleted chat. */
        mockRequestJson.mockImplementation(() => Promise.reject(new Error('Chat not found')))
        await act(async () => {
          answerPost?.()
          await sleep(300)
        })

        expect(useMothershipQueueStore.getState().queues[history.id]).toBeUndefined()
        expect(state.postBodies).toHaveLength(1)
      }
    )

    /** The same holds when the server read is the one a return to the tab makes. */
    it('queues a follow-up after a return to the tab finds a chat this tab saw deleted', async () => {
      const history = idleHistory('chat-restored-while-away')
      const running: MothershipChatHistory = { ...history, activeStreamId: 'turn-after-restore' }
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: running }))
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/api/mothership/chat/stream')) {
          if (String(input).includes('batch=true')) {
            return Response.json({ success: true, events: [], status: 'streaming' })
          }
          return new Response(new ReadableStream<Uint8Array>(), {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }
        return fetchStub(input, init)
      })
      const { getResult } = renderUseChatInChat(history.id, history)
      useMothershipQueueStore.getState().clearChat(history.id)

      await act(async () => {
        window.dispatchEvent(new Event('pageshow'))
      })
      await waitFor(() => getResult().isSending)
      await act(async () => {
        await getResult().sendMessage('Follow-up after coming back')
      })

      expect(
        useMothershipQueueStore.getState().queues[history.id]?.map((message) => message.content)
      ).toEqual(['Follow-up after coming back'])
    })

    /**
     * Another tab deletes the chat while this tab's send waits on the lock. The
     * busy refusal then rewrites the chat's history locally; that is not the
     * server returning the chat, so the delete must still hold.
     */
    it('keeps a chat deleted in another tab empty when a pending send there is refused as busy', async () => {
      const history = idleHistory('chat-deleted-in-other-tab')
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      let answerPost: (() => void) | undefined
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          return new Promise<Response>((resolve) => {
            answerPost = () =>
              resolve(
                Response.json(
                  { error: 'A response is already in progress for this chat.' },
                  { status: 409 }
                )
              )
          })
        }
        if (String(input).includes('/api/mothership/chat')) {
          return Response.json({ error: 'Chat not found' }, { status: 404 })
        }
        return fetchStub(input, init)
      })
      const { getResult } = renderUseChatInChat(history.id, history)
      await act(async () => {
        void getResult().sendMessage('Sent as another tab deleted the chat')
      })
      await waitFor(() => answerPost !== undefined)

      mockRequestJson.mockImplementation(() => Promise.reject(new Error('Chat not found')))
      handleMothershipChatStatusEvent(
        queryClient,
        'ws-1',
        JSON.stringify({ chatId: history.id, type: 'deleted', timestamp: Date.now() })
      )
      await act(async () => {
        answerPost?.()
        await sleep(300)
      })
      useMothershipQueueStore.getState().enqueue(history.id, { id: 'later', content: 'Later' })

      expect(useMothershipQueueStore.getState().queues[history.id]).toBeUndefined()
      expect(state.postBodies).toHaveLength(1)
    })

    /**
     * With Redis down the server refuses every send as busy without naming a
     * turn, and nothing is running. The message must be retried on a growing
     * delay, not resent as fast as each refusal comes back.
     */
    it('backs off retrying a send the server keeps refusing as busy without a turn', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      try {
        const history = idleHistory('chat-busy-without-redis')
        mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
        const redis = { up: false, acceptedPosts: 0 }
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) === '/api/mothership/chat' && init?.method === 'POST') {
            state.postBodies.push(JSON.parse(String(init.body)))
            if (redis.up) {
              redis.acceptedPosts++
              return emptySseResponse()
            }
            /** The server waits on the chat lock before refusing. */
            await sleep(5_000)
            return Response.json(
              { error: 'A response is already in progress for this chat.' },
              { status: 409 }
            )
          }
          return fetchStub(input, init)
        })
        const { getResult } = renderUseChatInChat(history.id, history)
        await act(async () => {
          void getResult().sendMessage('Refused while Redis is down')
          await vi.advanceTimersByTimeAsync(50)
        })
        for (let second = 0; second < 90; second++) {
          await act(async () => vi.advanceTimersByTimeAsync(1_000))
        }

        /** Back to back, a 5s refusal allows 18 attempts in 90s; backing off allows far fewer. */
        expect(state.postBodies.length).toBeGreaterThan(2)
        expect(state.postBodies.length).toBeLessThanOrEqual(8)

        /** Kept through every refusal: it goes out once Redis is back, under the same id. */
        redis.up = true
        for (let second = 0; second < 45; second++) {
          await act(async () => vi.advanceTimersByTimeAsync(1_000))
        }
        expect(redis.acceptedPosts).toBe(1)
        expect(state.postBodies.at(-1)?.message).toBe('Refused while Redis is down')
        expect(new Set(state.postBodies.map((body) => body.userMessageId)).size).toBe(1)
      } finally {
        vi.useRealTimers()
      }
    })

    /**
     * A send can wait several seconds on the server's chat lock behind another
     * tab's turn. Returning to the tab in that window must not abort it: when
     * the refusal arrives, the chat shows that turn running and the message
     * waits in the queue behind it.
     */
    it('keeps a send waiting on the chat lock when the user returns to the tab', async () => {
      const history: MothershipChatHistory = {
        ...idleHistory('chat-lock-wait-return'),
        activeStreamId: 'turn-from-another-tab',
      }
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      let answerPost: (() => void) | undefined
      let answered = false
      const tailsAfterRefusal: string[] = []
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          return new Promise<Response>((resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true,
            })
            answerPost = () =>
              resolve(
                Response.json(
                  {
                    error: 'A response is already in progress for this chat.',
                    activeStreamId: 'turn-from-another-tab',
                  },
                  { status: 409 }
                )
              )
          })
        }
        if (url.includes('/api/mothership/chat/stream')) {
          if (url.includes('batch=true')) {
            return Response.json({ success: true, events: [], status: 'streaming' })
          }
          if (answered) {
            tailsAfterRefusal.push(
              new URL(url, 'http://localhost').searchParams.get('streamId') ?? ''
            )
          }
          return new Response(new ReadableStream<Uint8Array>(), {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }
        return fetchStub(input, init)
      })
      const { getResult } = renderUseChatInChat(history.id, {
        ...history,
        activeStreamId: null,
      })
      await act(async () => {
        void getResult().sendMessage('Waiting on the lock')
      })
      await waitFor(() => answerPost !== undefined)

      await act(async () => {
        window.dispatchEvent(new Event('pageshow'))
        await sleep(100)
      })
      await act(async () => {
        answered = true
        answerPost?.()
        await sleep(300)
      })

      const queued = useMothershipQueueStore.getState().queues[history.id] ?? []
      expect(queued.map((message) => message.content)).toEqual(['Waiting on the lock'])
      expect(queued[0].resumeUserMessageId).toBe(state.postBodies[0].userMessageId)
      expect(tailsAfterRefusal).toContain('turn-from-another-tab')
      expect(getResult().isSending).toBe(true)
    })

    /**
     * A retry can be told "already sent" while the server's earlier attempt with
     * that id is still in flight and has opened no stream. The message must be
     * retried once that attempt settles, not read as a finished turn and dropped.
     */
    it('retries a send deduplicated against an attempt that opened no stream', async () => {
      const history = idleHistory('chat-deduped-without-stream')
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      let posts = 0
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          posts++
          if (posts === 1) {
            return Response.json(
              {
                error: 'This message was already sent.',
                activeStreamId: state.postBodies[0].userMessageId,
              },
              { status: 409 }
            )
          }
          return emptySseResponse()
        }
        if (url.includes('/api/mothership/chat/stream') && posts === 1) {
          return Response.json({ error: 'Stream not found' }, { status: 404 })
        }
        return fetchStub(input, init)
      })
      const { getResult } = renderUseChatInChat(history.id, history)

      await act(async () => {
        await getResult().sendMessage('Told it was already sent')
      })
      await waitFor(() => state.postBodies.length === 2, 5_000)

      expect(state.postBodies[1].message).toBe('Told it was already sent')
      expect(state.postBodies[1].userMessageId).toBe(state.postBodies[0].userMessageId)
    })

    /**
     * A first message from the new-chat surface can be refused as busy with no
     * turn to wait for (Redis down). It must wait out the same growing delay
     * there, not be handed to the surface's own send listener and resent at once.
     */
    it('backs off a busy refusal of a first message on the new-chat surface', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      try {
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) === '/api/mothership/chat' && init?.method === 'POST') {
            state.postBodies.push(JSON.parse(String(init.body)))
            /** Caps a hot loop so it fails the count below instead of starving the test. */
            if (state.postBodies.length > 20) return new Promise<Response>(() => {})
            return Response.json(
              { error: 'A response is already in progress for this chat.' },
              { status: 409 }
            )
          }
          return fetchStub(input, init)
        })
        const { getResult } = renderHomeLikeSurface()
        await act(async () => {
          void getResult().sendMessage('First message while Redis is down')
          await vi.advanceTimersByTimeAsync(50)
        })
        for (let second = 0; second < 10; second++) {
          await act(async () => vi.advanceTimersByTimeAsync(1_000))
        }

        /** 1s, 2s, 4s, 8s of backoff fit at most 4 attempts in 10s. */
        expect(state.postBodies.length).toBeGreaterThan(1)
        expect(state.postBodies.length).toBeLessThanOrEqual(4)
        expect(new Set(state.postBodies.map((body) => body.userMessageId)).size).toBe(1)
        expect(allQueuedMessages().map((message) => message.content)).toEqual([
          'First message while Redis is down',
        ])
      } finally {
        vi.useRealTimers()
      }
    })

    /**
     * The "already sent" check of a deduplicated send can resolve after the user
     * has moved to another chat and started a turn there. Stop must still stop
     * that new turn, not the one the stale check found.
     */
    it('keeps Stop on the new turn when a deduplicated send is checked after a chat switch', async () => {
      const history = idleHistory('chat-deduped-then-left')
      const other = idleHistory('chat-new-turn-after-switch')
      mockRequestJson.mockImplementation((_contract: AnyApiRouteContract, input: unknown) =>
        Promise.resolve({
          chat: JSON.stringify(input).includes(other.id) ? other : history,
        })
      )
      let finishCheck: (() => void) | undefined
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          if (state.postBodies.length === 1) {
            return Response.json(
              {
                error: 'This message was already sent.',
                activeStreamId: state.postBodies[0].userMessageId,
              },
              { status: 409 }
            )
          }
          return new Response(new ReadableStream<Uint8Array>(), {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }
        if (url.includes('/api/mothership/chat/stream') && finishCheck === undefined) {
          return new Promise<Response>((resolve) => {
            finishCheck = () =>
              resolve(Response.json({ success: true, events: [], status: 'streaming' }))
          })
        }
        return fetchStub(input, init)
      })
      const { getResult, navigate } = renderUseChatInChat(history.id, history)
      await act(async () => {
        void getResult().sendMessage('Already sent here')
      })
      await waitFor(() => finishCheck !== undefined)

      navigate(other.id, other)
      await act(async () => {
        void getResult().sendMessage('A new turn in the other chat')
      })
      await waitFor(() => state.postBodies.length === 2)
      await act(async () => {
        finishCheck?.()
        await sleep(100)
      })
      await act(async () => {
        await getResult().stopGeneration()
      })

      expect(state.abortBodies.map((body) => body.streamId)).toContain(
        state.postBodies[1].userMessageId
      )
      expect(state.abortBodies.map((body) => body.streamId)).not.toContain(
        state.postBodies[0].userMessageId
      )
    })

    /**
     * A chat this tab saw deleted can be restored from another tab without this
     * tab hearing of it. Once the chat loads, it exists, so a follow-up queued
     * behind its running turn must be kept.
     */
    it('queues a follow-up in a chat that loads after this tab saw it deleted', async () => {
      const history: MothershipChatHistory = {
        ...idleHistory('chat-restored-elsewhere'),
        activeStreamId: 'turn-still-running',
      }
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/api/mothership/chat/stream')) {
          if (String(input).includes('batch=true')) {
            return Response.json({ success: true, events: [], status: 'streaming' })
          }
          return new Response(new ReadableStream<Uint8Array>(), {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }
        return fetchStub(input, init)
      })
      useMothershipQueueStore.getState().clearChat(history.id)
      /** Loaded from the server, not seeded: only a server read confirms the chat exists. */
      const { getResult } = renderUseChatInChat(history.id)
      await waitFor(() => getResult().isSending)

      await act(async () => {
        await getResult().sendMessage('Follow-up after the restore')
      })

      expect(
        useMothershipQueueStore.getState().queues[history.id]?.map((message) => message.content)
      ).toEqual(['Follow-up after the restore'])
    })

    /** A stream lookup that fails for another reason does not prove a turn ran either. */
    it('retries a deduplicated send whose stream lookup failed', async () => {
      const history = idleHistory('chat-deduped-lookup-failed')
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      let posts = 0
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          posts++
          if (posts === 1) {
            return Response.json(
              {
                error: 'This message was already sent.',
                activeStreamId: state.postBodies[0].userMessageId,
              },
              { status: 409 }
            )
          }
          return emptySseResponse()
        }
        if (url.includes('/api/mothership/chat/stream') && posts === 1) {
          return Response.json({ error: 'Internal error' }, { status: 500 })
        }
        return fetchStub(input, init)
      })
      const { getResult } = renderUseChatInChat(history.id, history)

      await act(async () => {
        await getResult().sendMessage('Told it was already sent, lookup failed')
      })
      await waitFor(() => state.postBodies.length === 2, 5_000)

      expect(state.postBodies[1].message).toBe('Told it was already sent, lookup failed')
      expect(state.postBodies[1].userMessageId).toBe(state.postBodies[0].userMessageId)
    })

    /**
     * On the new-chat surface the "already sent" answer also names the chat the
     * earlier attempt opened. With no stream yet, the retry must still go out,
     * not wait under the new-chat key after the surface moved to that chat.
     */
    it('retries a first message deduplicated against an attempt that opened no stream', async () => {
      const opened = idleHistory('chat-opened-by-earlier-attempt')
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: opened }))
      let posts = 0
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/mothership/chat' && init?.method === 'POST') {
          state.postBodies.push(JSON.parse(String(init.body)))
          posts++
          if (posts === 1) {
            return Response.json(
              {
                error: 'This message was already sent.',
                activeStreamId: state.postBodies[0].userMessageId,
                chatId: opened.id,
              },
              { status: 409 }
            )
          }
          return emptySseResponse()
        }
        if (url.includes('/api/mothership/chat/stream') && posts === 1) {
          return Response.json({ error: 'Stream not found' }, { status: 404 })
        }
        return fetchStub(input, init)
      })
      const { getResult } = renderHomeLikeSurface()

      await act(async () => {
        await getResult().sendMessage('First message, told it was already sent')
      })
      await waitFor(() => state.postBodies.length === 2, 5_000)

      expect(state.postBodies[1].message).toBe('First message, told it was already sent')
      expect(state.postBodies[1].userMessageId).toBe(state.postBodies[0].userMessageId)
    })

    /** The `online` event can fire while no surface for the chat is mounted. */
    it('sends a held message when its chat mounts after the network came back', async () => {
      const history = idleHistory('chat-held-while-away')
      mockRequestJson.mockImplementation(() => Promise.resolve({ chat: history }))
      stubUnreachableSend()
      const first = renderUseChatInChat(history.id, history)
      await act(async () => {
        await first.getResult().sendMessage('Held while I was elsewhere')
      })
      await waitFor(
        () => useMothershipQueueStore.getState().queues[history.id]?.[0]?.hold === 'online'
      )
      first.unmount()

      network.online = true
      renderUseChatInChat(history.id, history)
      await waitFor(() => state.postBodies.length === 2)

      expect(state.postBodies[1].message).toBe('Held while I was elsewhere')
      expect(state.postBodies[1].userMessageId).toBe(state.postBodies[0].userMessageId)
    })
  })

  /**
   * A withdrawn send belongs to the chat it was sent to. The cross-surface
   * lanes deliver to whatever chat is mounted next, so routing a chat-bound
   * send through them would drop the message into a different conversation —
   * exactly what happens if the user switches chats mid-send. Its key is the
   * stable chat id, so re-queueing under that key is the durable retry.
   */
  it('re-queues a withdrawn chat-bound send instead of following the user', async () => {
    const { getResult, unmount } = renderUseChatInChat('chat-a')

    await act(async () => {
      void getResult().sendMessage('belongs to chat-a')
    })
    await waitFor(() => state.postBodies.length === 1)

    unmount()
    await waitFor(() => allQueuedMessages().length === 1)

    const queues = useMothershipQueueStore.getState().queues
    expect(Object.keys(queues)).toEqual(['chat-a'])
    expect(queues['chat-a'][0].content).toBe('belongs to chat-a')
    // Reused on the retry so the server deduplicates it.
    expect(queues['chat-a'][0].resumeUserMessageId).toBe(state.postBodies[0].userMessageId)
    // Must NOT have gone to the cross-surface handoff.
    expect(MothershipHandoffStorage.consume('ws-1')).toBeNull()
  })

  it.each(['active', 'complete', 'cancelled'] as const)(
    'removes a recovered queue entry already accepted by the server (%s)',
    async (status) => {
      useMothershipQueueStore.getState().enqueue('chat-a', {
        id: 'withdrawn-entry',
        content: 'check the trace for this req',
        resumeUserMessageId: 'accepted-request',
        hold: 'user',
      })
      const { getResult } = renderUseChatInChat('chat-a', {
        id: 'chat-a',
        title: 'Trace inspection',
        activeStreamId: status === 'active' ? 'accepted-request' : null,
        messages: [
          {
            id: 'accepted-request',
            role: 'user',
            content: 'check the trace for this req',
            timestamp: '',
          },
          ...(status === 'active'
            ? []
            : [
                {
                  id: 'accepted-answer',
                  role: 'assistant' as const,
                  content: '',
                  timestamp: '',
                  contentBlocks: [
                    {
                      type: 'complete' as const,
                      status:
                        status === 'cancelled'
                          ? MothershipStreamV1CompletionStatus.cancelled
                          : MothershipStreamV1CompletionStatus.complete,
                    },
                  ],
                },
              ]),
        ],
        resources: [],
      })
      await waitFor(() => getResult().messageQueue.length === 0)
      expect(state.postBodies).toHaveLength(0)
      expect(state.abortBodies).toHaveLength(0)
    }
  )

  it('keeps an unsent correction with matching text queued', async () => {
    useMothershipQueueStore.getState().enqueue('chat-a', {
      id: 'unsent-entry',
      content: 'check the trace for this req',
      hold: 'user',
      resumeUserMessageId: 'unsent-request',
    })
    const { getResult } = renderUseChatInChat('chat-a', {
      id: 'chat-a',
      title: 'Trace inspection',
      activeStreamId: null,
      messages: [
        {
          id: 'different-request',
          role: 'user',
          content: 'check the trace for this req',
          timestamp: '',
        },
      ],
      resources: [],
    })
    await act(async () => {})
    expect(getResult().messageQueue.map((entry) => entry.id)).toEqual(['unsent-entry'])
    expect(state.postBodies).toHaveLength(0)
  })

  it.each([
    { pendingPick: 'high', kept: 'high', saved: true },
    { pendingPick: 'low', kept: 'low', saved: false },
  ] as const)(
    'keeps a new chat effort picked while its first send is pending ($pendingPick)',
    async ({ pendingPick, kept, saved }) => {
      mockRequestJson.mockClear()
      useMothershipEffortStore.getState().reset()
      useMothershipEffortStore.getState().setNewChatEffort('low')
      const { getResult } = renderUseChat()
      await act(async () => {
        void getResult().sendMessage('Pick while pending')
      })
      await waitFor(() => state.postBodies.length === 1)
      expect(state.postBodies[0]).toMatchObject({ effort: 'low' })

      useMothershipEffortStore.getState().setNewChatEffort(pendingPick)
      const userMessageId = state.postBodies[0].userMessageId ?? ''
      await act(async () => {
        state.pendingAdmissions.get(userMessageId)?.()
      })
      await waitFor(() => !getResult().isSending)

      expect(useMothershipEffortStore.getState().chatEfforts[DEDUPED_CHAT_ID]?.effort).toBe(kept)
      const saves = mockRequestJson.mock.calls.filter(
        ([contract]) => contract.path === '/api/mothership/chats/[chatId]/effort'
      )
      expect(saves.map(([, input]) => input)).toEqual(
        saved ? [{ params: { chatId: DEDUPED_CHAT_ID }, body: { effort: kept } }] : []
      )
    }
  )

  it('saves the latest new-chat effort to the chat a deduplicated send names', async () => {
    mockRequestJson.mockClear()
    useMothershipEffortStore.getState().reset()
    useMothershipEffortStore.getState().setNewChatEffort('high')
    state.postBehavior = 'deduped'
    const { getResult } = renderUseChat()
    await act(async () => {
      void getResult().sendMessage('Retry of an admitted send')
    })
    await waitFor(() => state.postBodies.length === 1 && !getResult().isSending)

    expect(useMothershipEffortStore.getState().chatEfforts[DEDUPED_CHAT_ID]?.effort).toBe('high')
    const saves = mockRequestJson.mock.calls.filter(
      ([contract]) => contract.path === '/api/mothership/chats/[chatId]/effort'
    )
    expect(saves.map(([, input]) => input)).toEqual([
      { params: { chatId: DEDUPED_CHAT_ID }, body: { effort: 'high' } },
    ])
  })

  it('keeps a new-chat effort picked while the first send is pending when that send fails', async () => {
    const post = holdFirstSend()
    const surface = renderComposerSwap()
    act(() => useMothershipEffortStore.getState().setNewChatEffort('low'))
    await act(async () => {
      void surface.getResult().sendMessage('Plan the launch')
    })
    await waitFor(() => state.postBodies.length === 1)
    act(() => useMothershipEffortStore.getState().setNewChatEffort('medium'))

    await act(async () => {
      post.reject(new TypeError('Failed to fetch'))
    })
    await waitFor(() => surface.container.querySelector('main') !== null)

    expect(surface.shownEffort()).toBe('Medium')
  })

  it('starts the next new chat at the default after a first send stopped before admission', async () => {
    const surface = renderComposerSwap()
    act(() => useMothershipEffortStore.getState().setNewChatEffort('low'))
    await act(async () => {
      void surface.getResult().sendMessage('Plan the launch')
    })
    await waitFor(() => state.postBodies.length === 1)
    await act(async () => {
      await surface.getResult().stopGeneration()
    })
    await waitFor(() => surface.getResult().resolvedChatId === DEDUPED_CHAT_ID)

    surface.visit(`/workspace/ws-1/chat/${DEDUPED_CHAT_ID}`)
    surface.visit('/workspace/ws-1/home')
    await waitFor(() => surface.container.querySelector('main') !== null)

    expect(surface.shownEffort()).toBe('Medium')
  })

  it.each(['leaves the page', 'opens another chat'] as const)(
    'drops an unsent new-chat effort when the surface %s',
    (leave) => {
      useMothershipEffortStore.getState().reset()
      ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
      queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const root = createRoot(document.createElement('div'))
      mountedRoots.push(root)
      function Surface({ chatId }: { chatId?: string }) {
        useChat('ws-1', chatId)
        return null
      }
      const render = (chatId?: string) =>
        act(() =>
          root.render(
            <ToastProvider>
              <QueryClientProvider client={queryClient}>
                <Surface chatId={chatId} />
              </QueryClientProvider>
            </ToastProvider>
          )
        )
      render()
      useMothershipEffortStore.getState().setNewChatEffort('low')

      if (leave === 'leaves the page') act(() => root.unmount())
      else render('chat-other')

      expect(useMothershipEffortStore.getState().newChatEffort).toBeNull()
    }
  )

  describe('keeps what was sent or shown on screen', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame'] })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    const DETAIL_PATH = '/api/mothership/chats/[chatId]'

    function chatHistory(
      id: string,
      messages: MothershipChatHistory['messages'] = [],
      activeStreamId: string | null = null
    ): MothershipChatHistory {
      return { id, mode: 'agent', title: 'Tables', messages, activeStreamId, resources: [] }
    }

    function userRow(id: string, content: string) {
      return { id, role: 'user' as const, content, timestamp: '2026-01-01T00:00:00.000Z' }
    }

    /** Answers the chat POST with a stream the test writes text to. */
    function openStream(chatId: string) {
      const encoder = new TextEncoder()
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined
      let streamId = ''
      let seq = 0
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
          return fetchStub(input, init)
        }
        streamId = JSON.parse(String(init.body)).userMessageId
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream', 'x-mothership-chat-id': chatId } }
        )
      })
      return {
        streamId: () => streamId,
        write: (text: string) =>
          stream?.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                v: 1,
                seq: ++seq,
                ts: '',
                type: 'text',
                stream: { streamId },
                payload: { channel: 'assistant', text },
              })}\n\n`
            )
          ),
      }
    }

    function transcript(getResult: () => ReturnType<typeof useChat>) {
      return getResult().messages.map(({ role, content }) => `${role}: ${content}`)
    }

    it.each([429, 500])(
      'returns a message the server refused with %s to the queue of its chat',
      async (status) => {
        const chatId = `chat-refused-${status}`
        const history = chatHistory(chatId, [userRow('earlier', 'Earlier question')])
        mockRequestJson.mockImplementation((contract: AnyApiRouteContract) =>
          Promise.resolve(contract.path === DETAIL_PATH ? { chat: history } : { chats: [] })
        )
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
          String(input) === '/api/mothership/chat' && init?.method === 'POST'
            ? Response.json({ error: 'Try again shortly.' }, { status })
            : fetchStub(input, init)
        )
        const { getResult } = renderUseChatInChat(chatId, history)

        await act(async () => {
          await getResult().sendMessage('Compare the tables')
        })
        await act(async () => {
          await vi.advanceTimersByTimeAsync(20)
        })

        expect(getResult().error?.description).toBe('Try again shortly.')
        expect(getResult().isSending).toBe(false)
        expect(transcript(getResult)).toEqual(['user: Earlier question'])
        expect(getResult().messageQueue).toEqual([
          expect.objectContaining({
            content: 'Compare the tables',
            hold: 'refused',
            /** Only a server error leaves it open whether the message got in. */
            admissionUnknown: status >= 500,
          }),
        ])
      }
    )

    it('sends what is written after a refused message', async () => {
      const chatId = 'chat-after-refusal'
      const history = chatHistory(chatId)
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) =>
        Promise.resolve(contract.path === DETAIL_PATH ? { chat: history } : { chats: [] })
      )
      const posted: string[] = []
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
          return fetchStub(input, init)
        }
        posted.push(JSON.parse(String(init.body)).message)
        return posted.length === 1
          ? Response.json({ error: 'Not allowed here.' }, { status: 403 })
          : new Promise<Response>(() => {})
      })
      const { getResult } = renderUseChatInChat(chatId, history)
      await act(async () => {
        await getResult().sendMessage('Refused question')
      })
      await act(async () => {
        void getResult().sendMessage('Next question')
        await vi.advanceTimersByTimeAsync(20)
      })

      expect(posted).toEqual(['Refused question', 'Next question'])
      expect(getResult().messageQueue.map((message) => message.content)).toEqual([
        'Refused question',
      ])
    })

    it('sends the message after a refused one when the next queued message is sent', async () => {
      const chatId = 'chat-send-next'
      const history = chatHistory(chatId, [userRow('running', 'Earlier question')], 'running')
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) =>
        Promise.resolve(contract.path === DETAIL_PATH ? { chat: history } : { chats: [] })
      )
      const posted: string[] = []
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/api/mothership/chat/stream')) return new Promise<Response>(() => {})
        if (url !== '/api/mothership/chat' || init?.method !== 'POST') return fetchStub(input, init)
        posted.push(JSON.parse(String(init.body)).message)
        return new Promise<Response>(() => {})
      })
      useMothershipQueueStore.getState().enqueue(chatId, {
        id: 'refused',
        content: 'Refused question',
        hold: 'refused',
      })
      useMothershipQueueStore.getState().enqueue(chatId, { id: 'next', content: 'Next question' })
      const { getResult } = renderUseChatInChat(chatId, history)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20)
      })
      expect(posted).toEqual([])
      await act(async () => {
        void getResult().sendNow()
        await vi.advanceTimersByTimeAsync(100)
      })

      expect(posted).toEqual(['Next question'])
    })

    it('stays quiet when a background refresh fails while the transcript is showing', async () => {
      const chatId = 'chat-refresh-fails'
      const history = chatHistory(chatId, [userRow('earlier', 'Earlier question')])
      let failReads = false
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) => {
        if (contract.path !== DETAIL_PATH) return Promise.resolve({ chats: [] })
        return failReads
          ? Promise.reject(new Error('Service unavailable'))
          : Promise.resolve({ chat: history })
      })
      const { getResult } = renderUseChatInChat(chatId, history)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20)
      })
      failReads = true
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: mothershipChatKeys.detail(chatId) })
        await vi.advanceTimersByTimeAsync(20)
      })

      expect(getResult().messages.map(({ content }) => content)).toEqual(['Earlier question'])
      expect(getResult().error).toBeNull()
    })

    it('returns a refused message to its own chat after the user opened another', async () => {
      const history = chatHistory('chat-left')
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) =>
        Promise.resolve(contract.path === DETAIL_PATH ? { chat: history } : { chats: [] })
      )
      const post = holdFirstSend()
      const { getResult, navigate } = renderUseChatInChat('chat-left', history)
      await act(async () => {
        void getResult().sendMessage('Compare the tables')
        await vi.advanceTimersByTimeAsync(20)
      })
      navigate('chat-opened', chatHistory('chat-opened'))
      await act(async () => {
        post.resolve(Response.json({ error: 'Try again shortly.' }, { status: 429 }))
        await vi.advanceTimersByTimeAsync(20)
      })

      expect(
        useMothershipQueueStore.getState().queues['chat-left']?.map(({ content }) => content)
      ).toEqual(['Compare the tables'])
      expect(getResult().messages).toEqual([])
      expect(getResult().error).toBeNull()

      navigate('chat-left', history)
      const [refused] = getResult().messageQueue
      await act(async () => {
        void getResult().sendNow(refused.id)
        await vi.advanceTimersByTimeAsync(20)
      })
      expect(state.postBodies.at(-1)).toMatchObject({
        message: 'Compare the tables',
        chatId: 'chat-left',
      })
    })

    it('attaches to a turn that started although its send came back as a server error', async () => {
      const chatId = 'chat-admitted-then-failed'
      const streamReads: string[] = []
      let sentId = ''
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) =>
        Promise.resolve(
          contract.path === DETAIL_PATH
            ? {
                chat: chatHistory(
                  chatId,
                  sentId ? [userRow(sentId, 'Summarize the tables')] : [],
                  sentId || null
                ),
              }
            : { chats: [] }
        )
      )
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/api/mothership/chat/stream')) {
          streamReads.push(url)
          return new Promise<Response>(() => {})
        }
        if (url !== '/api/mothership/chat' || init?.method !== 'POST') return fetchStub(input, init)
        sentId = JSON.parse(String(init.body)).userMessageId
        return Response.json({ error: 'Bad gateway' }, { status: 502 })
      })
      const { getResult } = renderUseChatInChat(chatId, chatHistory(chatId))
      await act(async () => {
        await getResult().sendMessage('Summarize the tables')
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })

      expect(getResult().messageQueue).toEqual([])
      expect(getResult().isSending).toBe(true)
      expect(streamReads.some((url) => url.includes(sentId))).toBe(true)
    })

    it('keeps the first message of a new chat when it is stopped before the chat is read', async () => {
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) =>
        contract.path === DETAIL_PATH ? new Promise(() => {}) : Promise.resolve({ chats: [] })
      )
      const stream = openStream('chat-stopped-early')
      const { getResult } = renderUseChat()
      await act(async () => {
        void getResult().sendMessage('Summarize the tables')
        await vi.advanceTimersByTimeAsync(20)
      })
      await act(async () => {
        stream.write('Reading them now.')
        await vi.advanceTimersByTimeAsync(80)
      })
      expect(transcript(getResult)).toEqual([
        'user: Summarize the tables',
        'assistant: Reading them now.',
      ])

      await act(async () => {
        void getResult()
          .stopGeneration()
          .catch(() => {})
        await vi.advanceTimersByTimeAsync(20)
      })

      expect(transcript(getResult)).toEqual([
        'user: Summarize the tables',
        'assistant: Reading them now.',
      ])
    })

    it('keeps the partial reply when a stop lands on a transcript read before it', async () => {
      const chatId = 'chat-stopped-after-read'
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) =>
        contract.path === DETAIL_PATH ? new Promise(() => {}) : Promise.resolve({ chats: [] })
      )
      const stream = openStream(chatId)
      const { getResult } = renderUseChatInChat(chatId, chatHistory(chatId))
      await act(async () => {
        void getResult().sendMessage('Summarize the tables')
        await vi.advanceTimersByTimeAsync(20)
      })
      await act(async () => {
        stream.write('Reading them now.')
        await vi.advanceTimersByTimeAsync(80)
      })
      await act(async () => {
        queryClient.setQueryData(
          mothershipChatKeys.detail(chatId),
          chatHistory(
            chatId,
            [userRow(stream.streamId(), 'Summarize the tables')],
            stream.streamId()
          )
        )
      })

      await act(async () => {
        void getResult()
          .stopGeneration()
          .catch(() => {})
        await vi.advanceTimersByTimeAsync(20)
      })

      expect(transcript(getResult)).toEqual([
        'user: Summarize the tables',
        'assistant: Reading them now.',
      ])
    })

    it('keeps the reply of a chat it returned to when it is stopped before anything new streams', async () => {
      const chatId = 'chat-returned-and-stopped'
      const streamId = 'returned-turn'
      const question = userRow(streamId, 'Summarize the tables')
      const partial = {
        id: 'returned-reply',
        role: 'assistant' as const,
        content: 'Reading them now.',
        streamId,
        timestamp: '2026-01-01T00:00:01.000Z',
      }
      let served = chatHistory(chatId, [question, partial], streamId)
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) =>
        Promise.resolve(contract.path === DETAIL_PATH ? { chat: served } : { chats: [] })
      )
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes('/api/mothership/chat/stream')
          ? new Promise<Response>(() => {})
          : fetchStub(input, init)
      )
      const { getResult } = renderUseChatInChat(chatId, served)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(transcript(getResult)).toContain('assistant: Reading them now.')

      served = chatHistory(chatId, [question], null)
      await act(async () => {
        void getResult()
          .stopGeneration()
          .catch(() => {})
        await vi.advanceTimersByTimeAsync(50)
      })

      expect(transcript(getResult)).toEqual([
        'user: Summarize the tables',
        'assistant: Reading them now.',
      ])
    })

    it('keeps the live reply of a chat it returned to when a refresh leaves it out', async () => {
      const chatId = 'chat-returned-to'
      const streamId = 'running-turn'
      const running = chatHistory(chatId, [userRow(streamId, 'Summarize the tables')], streamId)
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) =>
        Promise.resolve(contract.path === DETAIL_PATH ? { chat: running } : { chats: [] })
      )
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (!url.includes('/api/mothership/chat/stream')) return fetchStub(input, init)
        if (url.includes('batch=true')) {
          return Response.json({ success: true, events: [], status: 'streaming' })
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  `data: ${JSON.stringify({
                    v: 1,
                    seq: 1,
                    ts: '',
                    type: 'text',
                    stream: { streamId, cursor: '1' },
                    payload: { channel: 'assistant', text: 'Reading them now.' },
                  })}\n\n`
                )
              )
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } }
        )
      })
      const { getResult } = renderUseChatInChat(chatId, running)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(transcript(getResult)).toContain('assistant: Reading them now.')

      await act(async () => {
        await queryClient.refetchQueries({ queryKey: mothershipChatKeys.detail(chatId) })
        await vi.advanceTimersByTimeAsync(20)
      })

      expect(getResult().isSending).toBe(true)
      expect(transcript(getResult)).toEqual([
        'user: Summarize the tables',
        'assistant: Reading them now.',
      ])
    })
  })

  it('loads the saved transcript once when its own stream completes', async () => {
    const chatId = 'chat-own-completion'
    const history: MothershipChatHistory = {
      id: chatId,
      mode: 'agent',
      title: 'Own stream',
      messages: [],
      activeStreamId: null,
      resources: [],
    }
    const saved = [
      { id: 'saved-user', role: 'user', content: 'Summarize the run' },
      { id: 'saved-assistant', role: 'assistant', content: 'Done.' },
    ]
    const detailRequests: string[] = []
    mockRequestJson.mockImplementation((contract: AnyApiRouteContract) => {
      if (contract.path !== '/api/mothership/chats/[chatId]') {
        return Promise.resolve({ chats: [] })
      }
      detailRequests.push(chatId)
      return Promise.resolve({ chat: { ...history, messages: saved } })
    })
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined
    let streamId: string | undefined
    const emit = (event: Omit<MothershipStreamV1EventEnvelope, 'v' | 'ts' | 'stream'>) =>
      stream?.enqueue(
        new TextEncoder().encode(
          `data: ${JSON.stringify({ v: 1, ts: '', stream: { streamId }, ...event })}\n\n`
        )
      )
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
        return fetchStub(input, init)
      }
      streamId = JSON.parse(String(init.body)).userMessageId
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream', 'x-mothership-chat-id': chatId } }
      )
    })
    const { getResult } = renderUseChatInChat(chatId, history)

    await act(async () => {
      void getResult().sendMessage('Summarize the run')
    })
    await waitFor(() => stream !== undefined)
    emit({ seq: 1, type: 'text', payload: { channel: 'assistant', text: 'Done.' } })
    await waitFor(
      () =>
        queryClient.getQueryData<MothershipChatHistory>(mothershipChatKeys.detail(chatId))
          ?.activeStreamId === streamId
    )
    /** The server publishes `completed` after persisting and before closing the stream. */
    handleMothershipChatStatusEvent(queryClient, 'ws-1', {
      chatId,
      type: 'completed',
      streamId,
    })
    emit({ seq: 2, type: 'complete', payload: { status: 'complete' } })
    stream?.close()

    await waitFor(() => !getResult().isSending && detailRequests.length > 0)
    await act(async () => {
      await sleep(50)
    })
    expect(detailRequests).toHaveLength(1)
    expect(
      queryClient
        .getQueryData<MothershipChatHistory>(mothershipChatKeys.detail(chatId))
        ?.messages.map((message) => message.id)
    ).toEqual(['saved-user', 'saved-assistant'])
  })

  it('keeps a completed Assistant answer through a late user-only transcript with a cleared stream marker', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const chatId = 'chat-assistant-stale-terminal-history'
      const history: MothershipChatHistory = {
        id: chatId,
        mode: 'assistant',
        title: 'Assistant answer',
        messages: [],
        activeStreamId: null,
        resources: [],
      }
      const staleRead = createDeferred<{ chat: MothershipChatHistory }>()
      const savedRead = createDeferred<{ chat: MothershipChatHistory }>()
      let firstDetailRead = true
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) => {
        if (contract.path === '/api/mothership/chats/[chatId]/stream-status') {
          return Promise.resolve({ success: true, activeStreamId: null })
        }
        if (contract.path !== '/api/mothership/chats/[chatId]') {
          return Promise.resolve({ chats: [] })
        }
        if (firstDetailRead) {
          firstDetailRead = false
          return staleRead.promise
        }
        return savedRead.promise
      })
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined
      let streamId: string | undefined
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
          return fetchStub(input, init)
        }
        streamId = JSON.parse(String(init.body)).userMessageId
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream', 'x-mothership-chat-id': chatId } }
        )
      })
      const { getResult } = renderUseChatInChat(chatId, history, undefined, undefined, 'assistant')
      await act(async () => {
        void getResult().sendMessage('Summarize the run')
        await vi.advanceTimersByTimeAsync(50)
      })
      if (!stream || !streamId) throw new Error('Assistant stream was not admitted')
      const userMessage = {
        id: streamId,
        role: 'user' as const,
        content: 'Summarize the run',
        timestamp: new Date().toISOString(),
      }
      await act(async () => {
        for (const event of [
          { seq: 1, type: 'text', payload: { channel: 'assistant', text: 'Done.' } },
          { seq: 2, type: 'complete', payload: { status: 'complete' } },
        ]) {
          stream?.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ v: 1, ts: '', stream: { streamId }, ...event })}\n\n`
            )
          )
        }
        stream?.close()
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(getResult().isSending).toBe(false)
      expect(getResult().messages.find((message) => message.role === 'assistant')?.streamId).toBe(
        streamId
      )
      expect(
        getResult()
          .messages.filter((message) => message.role === 'assistant')
          .map((message) => message.content)
      ).toEqual(['Done.'])

      await act(async () => {
        staleRead.resolve({ chat: { ...history, messages: [userMessage] } })
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(getResult().isSending).toBe(false)
      expect(
        getResult()
          .messages.filter((message) => message.role === 'assistant')
          .map((message) => message.content)
      ).toEqual(['Done.'])

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
        savedRead.resolve({
          chat: {
            ...history,
            messages: [
              userMessage,
              {
                id: 'saved-assistant',
                role: 'assistant',
                content: 'Done.',
                timestamp: userMessage.timestamp,
              },
            ],
          },
        })
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(getResult().messages.map((message) => message.id)).toEqual([
        streamId,
        'saved-assistant',
      ])
      expect(
        getResult()
          .messages.filter((message) => message.role === 'assistant')
          .map((message) => message.content)
      ).toEqual(['Done.'])
      expect(getResult().isSending).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  /**
   * The tab finalizes on the `complete` event, which reaches it before the server
   * saves the turn. A transcript read in that gap is the server's in-flight copy;
   * the tab must read again rather than keep it (live ids, the finished stream
   * still listed as running) until something else happens to refetch. That holds
   * when the save is slow, and when a follow-up is queued but not yet sent. While
   * it waits it polls only the stream status, so however slow the save, the
   * transcript is read twice: the in-flight copy and the saved one.
   */
  it.each([
    { label: 'right after the first read', unsavedReads: 1, heldFollowUp: false },
    { label: 'only after a slow save', unsavedReads: 9, heldFollowUp: false },
    { label: 'with a follow-up queued but held', unsavedReads: 1, heldFollowUp: true },
  ])(
    're-reads a transcript fetched before the server saved the finished turn ($label)',
    async ({ unsavedReads, heldFollowUp }) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const chatId = `chat-saved-after-complete-${unsavedReads}-${heldFollowUp}`
        const history: MothershipChatHistory = {
          id: chatId,
          mode: 'agent',
          title: 'Saved late',
          messages: [],
          activeStreamId: null,
          resources: [],
        }
        let streamId: string | undefined
        let completed = false
        let detailReads = 0
        /** Reads of either kind the server answers before the save lands. */
        let readsBeforeSave = unsavedReads
        const isSaved = () => readsBeforeSave-- <= 0
        mockRequestJson.mockImplementation((contract: AnyApiRouteContract) => {
          if (contract.path === '/api/mothership/chats/[chatId]/stream-status') {
            return Promise.resolve({
              success: true,
              activeStreamId: completed && !isSaved() ? (streamId ?? null) : null,
            })
          }
          if (contract.path !== '/api/mothership/chats/[chatId]') {
            return Promise.resolve({ chats: [] })
          }
          if (!completed) return Promise.resolve({ chat: history })
          detailReads++
          if (!isSaved() && streamId) {
            return Promise.resolve({
              chat: {
                ...history,
                activeStreamId: streamId,
                messages: [
                  { id: streamId, role: 'user', content: 'Summarize the run' },
                  { id: `live-assistant:${streamId}`, role: 'assistant', content: 'Done.' },
                ],
              },
            })
          }
          return Promise.resolve({
            chat: {
              ...history,
              messages: [
                { id: streamId, role: 'user', content: 'Summarize the run' },
                { id: 'saved-assistant', role: 'assistant', content: 'Done.' },
              ],
            },
          })
        })
        let stream: ReadableStreamDefaultController<Uint8Array> | undefined
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
            return fetchStub(input, init)
          }
          streamId = JSON.parse(String(init.body)).userMessageId
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                stream = controller
              },
            }),
            { headers: { 'Content-Type': 'text/event-stream', 'x-mothership-chat-id': chatId } }
          )
        })
        const { getResult } = renderUseChatInChat(chatId, history)

        await act(async () => {
          void getResult().sendMessage('Summarize the run')
          await vi.advanceTimersByTimeAsync(50)
        })
        expect(stream).toBeDefined()
        if (heldFollowUp) {
          useMothershipQueueStore
            .getState()
            .enqueue(chatId, { id: 'held-follow-up', content: 'And the next one' })
          useMothershipQueueStore.getState().setEditing(chatId, 'held-follow-up')
        }
        const emit = (event: Omit<MothershipStreamV1EventEnvelope, 'v' | 'ts' | 'stream'>) =>
          stream?.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ v: 1, ts: '', stream: { streamId }, ...event })}\n\n`
            )
          )
        const saved = () =>
          queryClient
            .getQueryData<MothershipChatHistory>(mothershipChatKeys.detail(chatId))
            ?.messages.some((message) => message.id === 'saved-assistant') === true
        await act(async () => {
          emit({ seq: 1, type: 'text', payload: { channel: 'assistant', text: 'Done.' } })
          completed = true
          emit({ seq: 2, type: 'complete', payload: { status: 'complete' } })
          stream?.close()
          await vi.advanceTimersByTimeAsync(50)
        })
        for (let second = 0; second < 90 && !saved(); second++) {
          await act(async () => vi.advanceTimersByTimeAsync(1_000))
        }

        expect(saved()).toBe(true)
        expect(
          queryClient.getQueryData<MothershipChatHistory>(mothershipChatKeys.detail(chatId))
            ?.activeStreamId
        ).toBeNull()
        expect(detailReads).toBe(2)
        expect(getResult().isSending).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    }
  )

  /**
   * The saved-turn re-read belongs to the chat view: once it unmounts, nothing
   * renders that chat, so the re-read must stop instead of refetching it for
   * minutes.
   */
  it('stops re-reading the saved turn when the chat view unmounts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const chatId = 'chat-reread-unmount'
      const history: MothershipChatHistory = {
        id: chatId,
        mode: 'agent',
        title: 'Never saved',
        messages: [],
        activeStreamId: null,
        resources: [],
      }
      let streamId: string | undefined
      let completed = false
      let detailReads = 0
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) => {
        if (contract.path !== '/api/mothership/chats/[chatId]') {
          return Promise.resolve({ chats: [] })
        }
        if (!completed || !streamId) return Promise.resolve({ chat: history })
        detailReads++
        return Promise.resolve({
          chat: {
            ...history,
            activeStreamId: streamId,
            messages: [
              { id: streamId, role: 'user', content: 'Summarize the run' },
              { id: `live-assistant:${streamId}`, role: 'assistant', content: 'Done.' },
            ],
          },
        })
      })
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== '/api/mothership/chat' || init?.method !== 'POST') {
          return fetchStub(input, init)
        }
        streamId = JSON.parse(String(init.body)).userMessageId
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream', 'x-mothership-chat-id': chatId } }
        )
      })
      const { getResult, unmount } = renderUseChatInChat(chatId, history)
      await act(async () => {
        void getResult().sendMessage('Summarize the run')
        await vi.advanceTimersByTimeAsync(50)
      })
      await act(async () => {
        stream?.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({ v: 1, ts: '', stream: { streamId }, seq: 1, type: 'complete', payload: { status: 'complete' } })}\n\n`
          )
        )
        completed = true
        stream?.close()
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(detailReads).toBeGreaterThan(0)

      unmount()
      const readsAtUnmount = detailReads
      for (let second = 0; second < 60; second++) {
        await act(async () => vi.advanceTimersByTimeAsync(1_000))
      }

      expect(detailReads).toBe(readsAtUnmount)
    } finally {
      vi.useRealTimers()
    }
  })

  describe.each([
    {
      kind: 'browser action',
      toolName: 'browser_list_tabs',
      arguments: {},
      lifetimeOf: () => mockExecuteBrowserToolOnClient.mock.calls[0]?.[5],
    },
    {
      kind: 'local file read',
      toolName: 'read_local_file',
      arguments: { path: '/Users/me/notes.txt' },
      lifetimeOf: () => mockExecuteLocalFilesystemTool.mock.calls[0]?.[3]?.signal,
    },
  ])('a desktop $kind in flight', ({ toolName, arguments: toolArguments, lifetimeOf }) => {
    const chatId = 'chat-desktop-action'
    const history: MothershipChatHistory = {
      id: chatId,
      mode: 'agent',
      title: 'Browser action',
      messages: [],
      activeStreamId: null,
      resources: [],
    }

    /** Opens a turn whose stream delivers one desktop tool call and stays open. */
    async function startDesktopAction() {
      let streamId: string | undefined
      const replays: string[] = []
      mockRequestJson.mockImplementation((contract: AnyApiRouteContract) =>
        Promise.resolve(
          contract.path === '/api/mothership/chats/[chatId]'
            ? { chat: { ...history, activeStreamId: streamId ?? null } }
            : { chats: [] }
        )
      )
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/api/mothership/chat/stream')) replays.push(url)
        if (url !== '/api/mothership/chat' || init?.method !== 'POST') {
          return fetchStub(input, init)
        }
        streamId = JSON.parse(String(init.body)).userMessageId
        const call: MothershipStreamV1EventEnvelope = {
          v: 1,
          seq: 1,
          ts: new Date().toISOString(),
          type: 'tool',
          stream: { streamId: streamId ?? '' },
          payload: {
            phase: 'call',
            executor: 'client',
            mode: 'async',
            toolName,
            toolCallId: 'desktop-call',
            arguments: toolArguments,
          },
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(call)}\n\n`))
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream', 'x-mothership-chat-id': chatId } }
        )
      })
      const chat = renderUseChatInChat(chatId, history)
      await act(async () => {
        void chat.getResult().sendMessage('List my tabs')
      })
      await waitFor(() => lifetimeOf() !== undefined)
      const toolSignal = lifetimeOf()
      if (!(toolSignal instanceof AbortSignal))
        throw new Error('The desktop action has no lifetime')
      return { ...chat, toolSignal, replays, streamId: () => streamId }
    }

    beforeEach(() => {
      libDesktopMockFns.mockIsDesktopApp.mockReturnValue(true)
      const stillRunning = () => new Promise<void>(() => {})
      mockExecuteBrowserToolOnClient.mockImplementation(stillRunning)
      mockExecuteLocalFilesystemTool.mockImplementation(stillRunning)
    })

    afterEach(() => {
      libDesktopMockFns.mockIsDesktopApp.mockReset()
    })

    it('keeps running when the window returns to view and the stream is recovered', async () => {
      const { toolSignal, replays } = await startDesktopAction()

      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      })
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await waitFor(() => replays.length > 0)

      expect(toolSignal.aborted).toBe(false)
    })

    it('keeps running when the chat view unmounts, so it finishes and reports its result', async () => {
      const { toolSignal, unmount } = await startDesktopAction()

      unmount()

      expect(toolSignal.aborted).toBe(false)
    })

    it('is still cancelled by Stop after the stream was recovered', async () => {
      const { toolSignal, replays, getResult } = await startDesktopAction()
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      })
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await waitFor(() => replays.length > 0)

      await act(async () => {
        await getResult().stopGeneration()
      })

      expect(toolSignal.aborted).toBe(true)
    })

    it('keeps running when the user stops a turn in another chat', async () => {
      const { toolSignal, navigate, getResult } = await startDesktopAction()
      navigate('chat-other', { ...history, id: 'chat-other' })
      await act(async () => {
        void getResult().sendMessage('Something else')
      })

      await act(async () => {
        await getResult().stopGeneration()
      })

      expect(toolSignal.aborted).toBe(false)
    })

    it('is still cancelled by Stop from the chat view reopened on its turn', async () => {
      const { toolSignal, unmount, streamId } = await startDesktopAction()
      unmount()
      const reopened = renderUseChatInChat(chatId, {
        ...history,
        activeStreamId: streamId() ?? null,
      })
      await waitFor(() => reopened.getResult().isSending)

      await act(async () => {
        await reopened.getResult().stopGeneration()
      })

      expect(toolSignal.aborted).toBe(true)
    })

    it('is cancelled when the user stops the chat', async () => {
      const { toolSignal, getResult } = await startDesktopAction()

      await act(async () => {
        await getResult().stopGeneration()
      })

      expect(toolSignal.aborted).toBe(true)
    })
  })
})
