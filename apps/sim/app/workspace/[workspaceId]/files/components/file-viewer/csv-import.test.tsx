/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { toast } from '@sim/emcn'
import { flushMacrotask } from '@sim/testing/helpers/async'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { useCsvTruncationImport } from '@/app/workspace/[workspaceId]/files/components/file-viewer/csv-import'
import { CsvTablePreview } from '@/app/workspace/[workspaceId]/files/components/file-viewer/csv-table-preview'

vi.mock(
  'next/navigation',
  async () => (await import('@sim/testing/mocks/next-navigation.mock')).nextNavigationMock
)
vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('@/hooks/queries/tables', () => ({ useImportFileAsTable: () => ({ mutate: vi.fn() }) }))
vi.mock('@/hooks/use-permission-config', () => ({
  usePermissionConfig: () => ({ isCapabilityAllowed: () => true }),
}))

interface PreviewedFile {
  id: string
  key: string
  name: string
}

function EditablePreview({ file }: { file: PreviewedFile }) {
  useCsvTruncationImport('workspace-1', file, 1000)
  return null
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(toast, 'warning').mockReturnValue('toast-id')
  container = document.createElement('div')
  root = createRoot(container)
})

afterEach(() => act(() => root.unmount()))

describe('the notice that a CSV preview is cut short', () => {
  it('shows once per file, not again after each save', () => {
    const show = (file: PreviewedFile) => act(() => root.render(<EditablePreview file={file} />))

    show({ id: 'file-1', key: 'version-1', name: 'orders.csv' })
    show({ id: 'file-1', key: 'version-2', name: 'orders.csv' })
    expect(toast.warning).toHaveBeenCalledTimes(1)

    show({ id: 'file-2', key: 'version-1', name: 'returns.csv' })
    expect(toast.warning).toHaveBeenCalledTimes(2)
  })

  it('shows once for a file too large to edit that changes while it is open', async () => {
    const client = new QueryClient()
    const show = async (version: number) => {
      apiClientRequestMockFns.mockRequestJson.mockResolvedValueOnce({
        headers: [`rows of version ${version}`],
        rows: [['1']],
        truncated: true,
      })
      const file = {
        id: 'file-1',
        key: `version-${version}`,
        name: 'orders.csv',
        updatedAt: new Date(version),
      } as WorkspaceFileRecord
      act(() =>
        root.render(
          <QueryClientProvider client={client}>
            <CsvTablePreview file={file} workspaceId='workspace-1' />
          </QueryClientProvider>
        )
      )
      await vi.waitFor(async () => {
        await act(flushMacrotask)
        expect(container.textContent).toContain(`rows of version ${version}`)
      })
    }

    await show(1)
    expect(toast.warning).toHaveBeenCalledTimes(1)

    await show(2)
    expect(toast.warning).toHaveBeenCalledTimes(1)
  })
})
