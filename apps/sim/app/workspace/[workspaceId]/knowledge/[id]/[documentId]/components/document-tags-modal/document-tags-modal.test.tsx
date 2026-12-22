/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import {
  listDocumentTagDefinitionsContract,
  listTagDefinitionsContract,
  updateKnowledgeDocumentTagsContract,
} from '@/lib/api/contracts/knowledge'
import type { DocumentData } from '@/lib/knowledge/types'
import { DocumentTagsModal } from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/components/document-tags-modal/document-tags-modal'

const DEFINITION = {
  id: 'definition-1',
  tagSlot: 'tag1',
  displayName: 'Team',
  fieldType: 'text',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
}

function buttonNamed(name: string) {
  return [...document.querySelectorAll('button')].find((button) => button.textContent === name)
}

describe('DocumentTagsModal', () => {
  let root: Root

  /** Lets settled queries reach the page. */
  const settle = () => act(async () => vi.advanceTimersByTimeAsync(0))

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    root = createRoot(document.body.appendChild(document.createElement('div')))
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.useRealTimers()
  })

  it.each([
    ['the document', listDocumentTagDefinitionsContract],
    ['the knowledge base', listTagDefinitionsContract],
  ])(
    'does not present an unread tag list as empty when the list for %s fails to load',
    async (_label, failingContract) => {
      let failing = true
      apiClientRequestMockFns.mockRequestJson.mockImplementation(async (contract) => {
        if (failing && contract === failingContract) throw new Error('Unavailable')
        return { data: [DEFINITION] }
      })
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

      await act(async () =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <DocumentTagsModal
              open
              onOpenChange={vi.fn()}
              knowledgeBaseId='kb-1'
              documentId='document-1'
              documentData={{ id: 'document-1', tag1: 'Design' } as DocumentData}
            />
          </QueryClientProvider>
        )
      )
      expect(buttonNamed('Apply tag')).toBeUndefined()
      expect(buttonNamed('Add tag')?.disabled ?? true).toBe(true)
      await settle()
      expect(buttonNamed('Try again')).toBeDefined()

      failing = false
      await act(async () => buttonNamed('Try again')?.click())
      await settle()
      expect(buttonNamed('Add tag')?.disabled).toBe(false)
    }
  )

  it('keeps showing loaded tags when a later refresh fails', async () => {
    apiClientRequestMockFns.mockRequestJson.mockResolvedValue({ data: [DEFINITION] })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <DocumentTagsModal
            open
            onOpenChange={vi.fn()}
            knowledgeBaseId='kb-1'
            documentId='document-1'
            documentData={{ id: 'document-1', tag1: 'Design' } as DocumentData}
          />
        </QueryClientProvider>
      )
    )
    await settle()
    expect(buttonNamed('Add tag')?.disabled).toBe(false)

    apiClientRequestMockFns.mockRequestJson.mockRejectedValue(new Error('Unavailable'))
    await act(async () => queryClient.refetchQueries())
    await settle()

    expect(buttonNamed('Try again')).toBeUndefined()
    expect(document.querySelector('button[aria-label="Remove tag"]')).not.toBeNull()
  })

  it('leaves a tag that is missing from a stale definition list untouched when removing another', async () => {
    apiClientRequestMockFns.mockRequestJson.mockResolvedValue({ data: [DEFINITION] })
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <DocumentTagsModal
            open
            onOpenChange={vi.fn()}
            knowledgeBaseId='kb-1'
            documentId='document-1'
            documentData={{ id: 'document-1', tag1: 'Design', tag2: 'EMEA' } as DocumentData}
          />
        </QueryClientProvider>
      )
    )
    const removeButton = () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Remove tag"]')
    await settle()
    expect(removeButton()).not.toBeNull()

    await act(async () => removeButton()?.click())

    const save = apiClientRequestMockFns.mockRequestJson.mock.calls.find(
      ([contract]) => contract === updateKnowledgeDocumentTagsContract
    )
    expect(save?.[1].body).toEqual({ tag1: '' })
  })
})
