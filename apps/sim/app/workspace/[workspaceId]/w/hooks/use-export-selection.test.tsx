/**
 * @vitest-environment jsdom
 *
 * Exports a selection and imports the downloaded ZIP through the real import hook, against an
 * in-memory server that refuses two sibling folders with one name, as the real one does.
 */
import { act, type ChangeEvent } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { emcnMock, emcnMockFns } from '@sim/testing/mocks/emcn.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/emcn', () => emcnMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

/** Loaded on demand by the hooks; imported here so no test's timeout pays for the cold load. */
import '@/lib/workflows/operations/import-export'
import '@/stores/workflow-diff/store'
import { createFolderContract } from '@/lib/api/contracts/folders'
import { createWorkflowContract, exportWorkflowStateContract } from '@/lib/api/contracts/workflows'
import { getQueryClient } from '@/app/_shell/providers/get-query-client'
import { useExportSelection } from '@/app/workspace/[workspaceId]/w/hooks/use-export-selection'
import { useImportWorkflow } from '@/app/workspace/[workspaceId]/w/hooks/use-import-workflow'
import { folderKeys } from '@/hooks/queries/utils/folder-keys'
import { workflowKeys } from '@/hooks/queries/utils/workflow-keys'

const SOURCE = 'ws-source'
const TARGET = 'ws-target'

const FOLDERS = [
  { id: 'sales', name: 'Sales', parentId: null },
  { id: 'sales-reports', name: 'Q3 / Reports', parentId: 'sales' },
  { id: 'support', name: 'Support', parentId: null },
  { id: 'support-reports', name: 'Q3 / Reports', parentId: 'support' },
]

const WORKFLOWS = [
  { id: 'wf-root', name: 'Root', folderId: null },
  { id: 'wf-sales', name: 'Sales flow', folderId: 'sales' },
  { id: 'wf-sales-report', name: 'Sales report', folderId: 'sales-reports' },
  { id: 'wf-support', name: 'Support flow', folderId: 'support' },
  { id: 'wf-support-report', name: 'Support report', folderId: 'support-reports' },
]

interface CreatedFolder {
  id: string
  name: string
  parentId: string | null
}

let createdFolders: CreatedFolder[]
let createdWorkflows: Array<{ name: string; folderId: string | null }>
let unreadableWorkflowIds: Set<string>
let downloads: Blob[]
let root: Root
let hooks: {
  exportSelection: ReturnType<typeof useExportSelection>['handleExportSelection']
  importFile: ReturnType<typeof useImportWorkflow>['handleFileChange']
}

function respond(
  contract: unknown,
  input: { params?: { id: string }; body?: Record<string, unknown> }
) {
  if (contract === exportWorkflowStateContract) {
    if (input.params && unreadableWorkflowIds.has(input.params.id)) {
      throw new Error('Access denied')
    }
    return { data: { state: { blocks: {}, edges: [], loops: {}, parallels: {}, variables: {} } } }
  }
  if (contract === createFolderContract) {
    const name = String(input.body?.name)
    const parentId = (input.body?.parentId as string | undefined) ?? null
    if (createdFolders.some((folder) => folder.name === name && folder.parentId === parentId)) {
      throw new Error('A folder with this name already exists in this location')
    }
    const folder = { id: `new-folder-${createdFolders.length}`, name, parentId }
    createdFolders.push(folder)
    return { folder }
  }
  if (contract === createWorkflowContract) {
    const name = String(input.body?.name)
    createdWorkflows.push({ name, folderId: input.body?.folderId as string | null })
    return { id: `new-workflow-${createdWorkflows.length}`, name }
  }
  return {}
}

/** Where each imported workflow landed, as folder names below the import's own folder. */
function importedPaths(): string[] {
  return createdWorkflows
    .map(({ name, folderId }) => {
      const path = [name]
      let folder = createdFolders.find(({ id }) => id === folderId)
      while (folder?.parentId) {
        path.unshift(folder.name)
        const { parentId } = folder
        folder = createdFolders.find(({ id }) => id === parentId)
      }
      return path.join(' > ')
    })
    .sort()
}

/** jsdom blobs have no `arrayBuffer`, so the bytes are read for the file the importer is given. */
async function importDownload() {
  const bytes = await new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.readAsArrayBuffer(downloads[0])
  })
  const file = { name: 'selection.zip', arrayBuffer: async () => bytes }
  await act(() =>
    hooks.importFile({ target: { files: [file] } } as unknown as ChangeEvent<HTMLInputElement>)
  )
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  createdFolders = []
  createdWorkflows = []
  unreadableWorkflowIds = new Set()
  downloads = []
  apiClientRequestMockFns.mockRequestJson.mockImplementation(async (contract, input) =>
    respond(contract, input)
  )
  URL.createObjectURL = (blob) => {
    downloads.push(blob as Blob)
    return 'blob:download'
  }
  URL.revokeObjectURL = () => {}
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

  const queryClient = getQueryClient()
  queryClient.setQueryData(folderKeys.list(SOURCE, 'active', 'workflow'), FOLDERS)
  queryClient.setQueryData(workflowKeys.list(SOURCE, 'active'), WORKFLOWS)

  function Probe() {
    hooks = {
      exportSelection: useExportSelection({ workspaceId: SOURCE }).handleExportSelection,
      importFile: useImportWorkflow({ workspaceId: TARGET }).handleFileChange,
    }
    return null
  }
  root = createRoot(document.createElement('div'))
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>
    )
  )
})

afterEach(() => {
  act(() => root.unmount())
  getQueryClient().clear()
})

describe('exporting a selection and importing it back', () => {
  it('keeps the folder tree when a nested folder is selected along with its parent', async () => {
    await act(() => hooks.exportSelection(['wf-root', 'wf-sales'], ['sales-reports', 'sales']))
    await importDownload()

    expect(importedPaths()).toEqual([
      'Root',
      'Sales > Q3 / Reports > Sales report',
      'Sales > Sales flow',
    ])
    expect(emcnMockFns.mockToast.error).not.toHaveBeenCalled()
  })

  it('keeps same-named folders from different parents apart', async () => {
    await act(() => hooks.exportSelection([], ['sales-reports', 'support-reports']))
    await importDownload()

    expect(importedPaths()).toEqual([
      'Q3 / Reports (1) > Support report',
      'Q3 / Reports > Sales report',
    ])
  })

  it('exports the rest and names the workflows it could not read', async () => {
    unreadableWorkflowIds = new Set(['wf-sales-report'])

    await act(() => hooks.exportSelection(['wf-root'], ['sales']))
    expect(emcnMockFns.mockToast.warning).toHaveBeenCalledWith("Couldn't export 1 of 3 items", {
      description: 'Sales report: Access denied',
    })

    await importDownload()
    expect(importedPaths()).toEqual(['Root', 'Sales > Sales flow'])
  })

  it('downloads nothing when no workflow could be read', async () => {
    unreadableWorkflowIds = new Set(['wf-sales', 'wf-sales-report'])

    await act(() => hooks.exportSelection([], ['sales']))

    expect(downloads).toEqual([])
    expect(emcnMockFns.mockToast.error).toHaveBeenCalledOnce()
  })
})
