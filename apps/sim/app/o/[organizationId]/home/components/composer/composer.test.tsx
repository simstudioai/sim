/** @vitest-environment jsdom */
import { act, type ComponentProps, useState } from 'react'
import { ToastProvider } from '@sim/emcn'
import {
  createMockDeploymentShape,
  deploymentShapeMock,
  deploymentShapeMockFns,
} from '@sim/testing/mocks/deployment-shape.mock'
import { integrationMatcherMock } from '@sim/testing/mocks/integration-matcher.mock'
import {
  organizationProviderMock,
  organizationProviderMockFns,
} from '@sim/testing/mocks/organization-provider.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useComposerSubmission } from '@/hooks/use-composer-submission'
import type { useSpeechToText } from '@/hooks/use-speech-to-text'
import {
  useMothershipEffortStore,
  useMothershipPlanEffortStore,
} from '@/stores/mothership-effort/store'

const mocks = vi.hoisted(() => ({
  plan: false,
  advanced: false,
  speech: vi.fn<typeof useSpeechToText>(),
  toggleListening: vi.fn(),
  resetTranscript: vi.fn(),
  submit: vi.fn(),
  contexts: vi.fn(),
  upload: vi.fn(),
  organizationSkills: vi.fn(),
  resourceMenu: vi.fn(),
  openResourceMenu: vi.fn(),
}))

vi.mock('@/lib/core/config/deployment-shape', () => deploymentShapeMock)
vi.mock('@/hooks/queries/skills', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSkills: () => ({ data: [] }),
  useOrganizationSkills: (organizationId: string, options: { enabled: boolean }) =>
    mocks.organizationSkills(organizationId, options),
}))
vi.mock('@/hooks/queries/mcp', () => ({ useMcpToolServers: () => ({ data: [] }) }))
vi.mock('@/blocks/integration-matcher', () => integrationMatcherMock)
vi.mock(
  '@/app/workspace/[workspaceId]/home/components/user-input/components/plus-menu-dropdown/plus-menu-dropdown',
  async () => {
    const { forwardRef, useImperativeHandle } = await import('react')
    return {
      PlusMenuDropdown: forwardRef((props, ref) => {
        mocks.resourceMenu(props)
        useImperativeHandle(ref, () => ({
          open: mocks.openResourceMenu,
          close: vi.fn(),
          moveActive: vi.fn(),
          selectActive: () => 'empty',
        }))
        return null
      }),
    }
  }
)

vi.mock('@/hooks/use-speech-to-text', () => ({ useSpeechToText: mocks.speech }))
vi.mock('@/lib/uploads/client/session-upload', () => ({ uploadInternalFileSession: mocks.upload }))
vi.mock('@/hooks/use-animated-placeholder', () => ({ useAnimatedPlaceholder: () => 'Ask Sim to' }))
vi.mock('@/hooks/use-chat-input-focus', () => ({ useChatInputFocus: vi.fn() }))
vi.mock('@/app/o/[organizationId]/providers/organization-provider', () => organizationProviderMock)

import { Composer } from '@/app/o/[organizationId]/home/components/composer/composer'
import { FeatureFlagsProvider } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { useFileAttachments } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/copilot/components/user-input/hooks/use-file-attachments'

const deploymentShape = () => createMockDeploymentShape()
deploymentShapeMockFns.mockUseDeploymentShape.mockImplementation(deploymentShape)
deploymentShapeMockFns.mockGetDeploymentShape.mockImplementation(deploymentShape)
organizationProviderMockFns.mockUseOrganizationContext.mockReturnValue({
  organization: { id: 'organization-a' },
})

let root: Root
let container: HTMLDivElement
let queryClient: QueryClient

beforeEach(() => {
  mocks.advanced = false
  useMothershipEffortStore.getState().reset()
  useMothershipPlanEffortStore.getState().reset()
  mocks.plan = false
  vi.clearAllMocks()
  mocks.organizationSkills.mockImplementation(
    (_organizationId: string, { enabled }: { enabled: boolean }) => ({
      data: enabled
        ? [{ id: 'skill-a', name: 'review', workspaceId: 'workspace-a', workspaceName: 'Team' }]
        : undefined,
      isLoading: false,
    })
  )
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  HTMLElement.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal(
    'DataTransfer',
    class {
      files: File[] = []
      items = { add: (file: File) => this.files.push(file) }
    }
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  )
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:image-preview')
      static revokeObjectURL = vi.fn()
    }
  )
  mocks.upload.mockResolvedValue({
    key: 'assistant/organization-a/user-a/image-a/screenshot.png',
    path: '/api/files/serve/image-a?context=mothership',
  })
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  )
  mocks.speech.mockReturnValue({
    isSupported: true,
    isListening: false,
    audioLevels: new Float32Array(5),
    toggleListening: mocks.toggleListening,
    resetTranscript: mocks.resetTranscript,
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
  container.remove()
  queryClient.clear()
})

async function render(
  isInitialView: boolean,
  initialValue = 'Summarize',
  requestMode: 'agent' | 'assistant' | 'plan' = 'assistant',
  controls: Pick<
    ComponentProps<typeof Composer>,
    'isSending' | 'restoredContexts' | 'onSendQueuedHead'
  > = { isSending: false }
) {
  function Harness() {
    const [value, setValue] = useState(initialValue)
    const submission = useComposerSubmission({ mode: requestMode })
    const files = useFileAttachments({
      userId: 'user-a',
      organizationId: 'organization-a',
      requestMode,
      disabled: submission.pending,
    })
    return (
      <Composer
        requestMode={requestMode}
        submission={submission}
        restoredContexts={controls.restoredContexts}
        value={value}
        files={files}
        onChange={setValue}
        isInitialView={isInitialView}
        isSending={controls.isSending}
        onStop={vi.fn()}
        onSendQueuedHead={controls.onSendQueuedHead}
        onSubmit={(text, contexts) => {
          mocks.submit(text, files.attachedFiles)
          mocks.contexts(contexts)
          setValue('')
          files.clearAttachedFiles()
        }}
      />
    )
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <FeatureFlagsProvider
          flags={{
            dashboards: false,
            'workflow-tests': false,
            changelog: false,
            'mothership-model-selector': mocks.advanced,
            'mothership-plan-mode': mocks.plan,
          }}
        >
          <Harness />
        </FeatureFlagsProvider>
      </QueryClientProvider>
    )
  )
}

function sendButton(): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')
  if (!button) throw new Error('The Send button did not render')
  return button
}

function fileList(files: File[]): FileList {
  return Object.assign(files, { item: (index: number) => files[index] ?? null })
}

async function paste(files: File[]) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      files: fileList(files),
      items: files.map((file) => ({ kind: 'file', getAsFile: () => file })),
      getData: () => '',
      types: [],
    },
  })
  await act(async () =>
    container
      .querySelector<HTMLInputElement | HTMLTextAreaElement>('[aria-label="Ask Sim"]')!
      .dispatchEvent(event)
  )
  return event
}

it.each([false, true])(
  'keeps restored queued skills scoped and warns about lost context (%s)',
  async (invalidContext) => {
    let restore: () => void = () => {}
    function Harness() {
      const [value, setValue] = useState('Original draft')
      const [contexts, setContexts] =
        useState<ComponentProps<typeof Composer>['restoredContexts']>()
      restore = () => {
        setValue('/review fix this @Browser')
        setContexts([
          { kind: 'skill', skillId: 'skill-a', label: 'review', workspaceId: 'workspace-a' },
          ...(invalidContext
            ? [
                {
                  kind: 'browser_tab' as const,
                  tabId: 'tab-a',
                  label: 'Browser',
                  selection: { text: 'Selected passage', title: 'x'.repeat(513) },
                },
              ]
            : []),
        ])
      }
      const submission = useComposerSubmission({ mode: 'agent' })
      const files = useFileAttachments({
        userId: 'user-a',
        organizationId: 'organization-a',
        requestMode: 'agent',
        disabled: submission.pending,
      })
      return (
        <Composer
          requestMode='agent'
          submission={submission}
          value={value}
          onChange={setValue}
          restoredContexts={contexts}
          files={files}
          isInitialView={false}
          isSending={false}
          onStop={() => {}}
          onSubmit={mocks.submit}
        />
      )
    }
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <FeatureFlagsProvider
            flags={{
              dashboards: false,
              'workflow-tests': false,
              changelog: false,
              'mothership-model-selector': mocks.advanced,
              'mothership-plan-mode': mocks.plan,
            }}
          >
            <Harness />
            <ToastProvider />
          </FeatureFlagsProvider>
        </QueryClientProvider>
      )
    )
    await act(async () => restore())
    expect(
      container.querySelector<HTMLInputElement | HTMLTextAreaElement>('[aria-label="Ask Sim"]')!
        .value
    ).toBe('\u2003review fix this @Browser')
    if (invalidContext) expect(document.body.textContent).toContain('Reattach it before sending.')
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click()
    )
    expect(mocks.submit).toHaveBeenLastCalledWith('/review fix this @Browser', [
      { kind: 'skill', skillId: 'skill-a', label: 'review', workspaceId: 'workspace-a' },
    ])
  }
)

/** Renders an agent composer whose organization skills stay loading until `finishLoading`. */
async function renderWhileSkillsLoad() {
  let loaded = false
  mocks.organizationSkills.mockImplementation(
    (_organizationId: string, { enabled }: { enabled: boolean }) => ({
      data:
        enabled && loaded
          ? [{ id: 'skill-a', name: 'review', workspaceId: 'workspace-a', workspaceName: 'Team' }]
          : undefined,
      isLoading: enabled && !loaded,
      failureCount: 0,
    })
  )
  let restore: (text: string) => void = () => {}
  let rerender: () => void = () => {}
  function Harness() {
    const [value, setValue] = useState('')
    const [, setRevision] = useState(0)
    restore = setValue
    rerender = () => setRevision((revision) => revision + 1)
    const submission = useComposerSubmission({ mode: 'agent' })
    const files = useFileAttachments({
      userId: 'user-a',
      organizationId: 'organization-a',
      requestMode: 'agent',
      disabled: submission.pending,
    })
    return (
      <Composer
        requestMode='agent'
        submission={submission}
        value={value}
        onChange={setValue}
        files={files}
        isInitialView={false}
        isSending={false}
        onStop={() => {}}
        onSubmit={(text, contexts) => {
          mocks.submit(text)
          mocks.contexts(contexts)
        }}
      />
    )
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <FeatureFlagsProvider
          flags={{
            dashboards: false,
            'workflow-tests': false,
            changelog: false,
            'mothership-model-selector': false,
            'mothership-plan-mode': false,
          }}
        >
          <Harness />
        </FeatureFlagsProvider>
      </QueryClientProvider>
    )
  )
  return {
    restore: (text: string) => act(async () => restore(text)),
    finishLoading: () => {
      loaded = true
      return act(async () => rerender())
    },
  }
}

async function pressEnter() {
  const input = container.querySelector<HTMLTextAreaElement>('[aria-label="Ask Sim"]')
  if (!input) throw new Error('The composer input did not render')
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  )
}

it('holds a skill in restored text until the organization skills it triggered load, then chips it', async () => {
  const skills = await renderWhileSkillsLoad()
  await skills.restore('/review the draft')

  expect(sendButton().disabled).toBe(true)
  await pressEnter()
  expect(mocks.submit).not.toHaveBeenCalled()

  await skills.finishLoading()
  await pressEnter()
  expect(mocks.contexts).toHaveBeenLastCalledWith([
    { kind: 'skill', skillId: 'skill-a', label: 'review', workspaceId: 'workspace-a' },
  ])
})

it('sends restored text whose slashes are a link while the organization skills load', async () => {
  const skills = await renderWhileSkillsLoad()
  await skills.restore('see https://a/b')

  await pressEnter()
  expect(mocks.submit).toHaveBeenLastCalledWith('see https://a/b')
})

it('shows global built-ins once with no workspace label and submits no invented workspace', async () => {
  mocks.organizationSkills.mockReturnValue({ data: [], isLoading: false })
  await render(true, '', 'agent')
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Skills"]')!.click()
  )
  const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  const research = rows.filter((row) => row.textContent === 'research')
  expect(research).toHaveLength(1)
  expect(rows).toHaveLength(4)
  await act(async () => research[0].click())
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click()
  )
  expect(mocks.contexts).toHaveBeenLastCalledWith([
    { kind: 'skill', skillId: 'builtin-research', label: 'research' },
  ])
})

it('holds Enter and Send on a typed skill while the organization skills load, choosing no built-in', async () => {
  mocks.organizationSkills.mockReturnValue({ data: undefined, isLoading: true, failureCount: 0 })
  await render(true, '', 'agent')
  const input = container.querySelector<HTMLTextAreaElement>('[aria-label="Ask Sim"]')
  if (!input) throw new Error('The composer input did not render')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      input,
      '/table'
    )
    input.setSelectionRange(6, 6)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await pressEnter()
  await act(async () => sendButton().click())
  expect(mocks.submit).not.toHaveBeenCalled()
  expect(input.value).toBe('/table')
})

it.each([
  ['agent', false],
  ['assistant', false],
  ['agent', true],
  ['assistant', true],
] as const)(
  'queues once then sends immediately on rapid double Enter (%s, attachment: %s)',
  async (mode, withAttachment) => {
    const sendHead = vi.fn()
    await render(false, withAttachment ? '' : 'Use the latest report', mode, {
      isSending: true,
      onSendQueuedHead: sendHead,
    })
    if (withAttachment) await paste([new File(['image'], 'follow-up.png', { type: 'image/png' })])
    const input = container.querySelector<HTMLTextAreaElement>('[aria-label="Ask Sim"]')!
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      expect(mocks.submit).toHaveBeenCalledTimes(1)
      expect(sendHead).not.toHaveBeenCalled()
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(mocks.submit).toHaveBeenCalledTimes(1)
    expect(sendHead).toHaveBeenCalledExactlyOnceWith()
    expect(input.value).toBe('')
  }
)
