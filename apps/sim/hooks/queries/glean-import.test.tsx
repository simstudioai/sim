/** @vitest-environment jsdom */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { emcnMock } from '@sim/testing/mocks/emcn.mock'
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('@sim/emcn', () => emcnMock)

import {
  getGleanImportContract,
  listGleanImportItemsContract,
  updateGleanImportSelectionContract,
} from '@/lib/api/contracts/glean-import'
import {
  useGleanImport,
  useGleanImportItems,
  useUpdateGleanImportSelection,
} from '@/hooks/queries/glean-import'
import { gleanImportKeys } from '@/hooks/queries/utils/glean-import-keys'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

let root: Root
let client: QueryClient

beforeEach(() => {
  mockRequestJson.mockReset()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(document.createElement('div'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  focusManager.setFocused(undefined)
  client.clear()
})

/** Each try lets React finish first: it holds back what it renders until its own callback ends. */
function settled(check: () => void) {
  return vi.waitFor(async () => {
    await act(async () => {})
    check()
  })
}

it('puts back only the choice that failed to save, and keeps the one made after it', async () => {
  const saves: { id: string; fail: () => void }[] = []
  mockRequestJson.mockImplementation((contract, { body }) => {
    if (contract === listGleanImportItemsContract) {
      const items = ['first', 'second'].map((id) => ({ id, section: 'artifact', selected: true }))
      return Promise.resolve({ items, nextCursor: null })
    }
    expect(contract).toBe(updateGleanImportSelectionContract)
    return new Promise((_resolve, reject) => {
      saves.push({
        id: body.items[0].id,
        fail: () => reject(new Error('Not saved')),
      })
    })
  })

  let list!: ReturnType<typeof useGleanImportItems>
  let choose!: ReturnType<typeof useUpdateGleanImportSelection>
  function Probe() {
    list = useGleanImportItems('org-1', { section: 'artifact', asOf: 'run' })
    choose = useUpdateGleanImportSelection('org-1')
    return null
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>
    )
  )
  const ticked = () =>
    list.data?.pages
      .flatMap(({ items }) => items.filter(({ selected }) => selected))
      .map(({ id }) => id)
  const untick = (id: string) =>
    act(async () =>
      choose.mutate({ section: 'artifact', body: { items: [{ id, selected: false }] } })
    )
  await settled(() => expect(ticked()).toEqual(['first', 'second']))

  await untick('first')
  await untick('second')
  await settled(() => expect(ticked()).toEqual([]))
  expect(saves.map(({ id }) => id)).toEqual(['first'])

  saves[0].fail()
  await settled(() => expect(saves.map(({ id }) => id)).toEqual(['first', 'second']))
  await settled(() => expect(ticked()).toEqual(['first']))
})

it('keeps showing a choice that is being saved when the person comes back to the page', async () => {
  mockRequestJson.mockImplementation((contract) =>
    contract === getGleanImportContract
      ? Promise.resolve({ import: { keepImporting: true, latestRun: null } })
      : new Promise(() => {})
  )
  let current!: ReturnType<typeof useGleanImport>
  let choose!: ReturnType<typeof useUpdateGleanImportSelection>
  function Probe() {
    current = useGleanImport('org-1')
    choose = useUpdateGleanImportSelection('org-1')
    return null
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>
    )
  )
  await settled(() => expect(current.data?.keepImporting).toBe(true))
  await act(async () => choose.mutate({ body: { keepImporting: false } }))
  await settled(() => expect(current.data?.keepImporting).toBe(false))

  const later = Date.now() + 60_000
  vi.spyOn(Date, 'now').mockReturnValue(later)
  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })
  await settled(() => expect(client.isFetching()).toBe(0))
  expect(client.getQueryData(gleanImportKeys.detail('org-1'))).toMatchObject({
    keepImporting: false,
  })
})
