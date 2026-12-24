import { workflowExecutionLogs } from '@sim/db/schema'
import { queueTableRows } from '@sim/testing/mocks/database.mock'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)

import {
  describeWorkflowRunFiles,
  getWorkflowRunFiles,
} from '@/lib/workflows/executor/execution-run-files'
import type { UserFile } from '@/executor/types'

const mockDownloadFile = storageServiceMockFns.mockDownloadFile

const WORKFLOW_ID = 'workflow-1'
const RUN_ID = 'run-1'

function runFile(overrides: Partial<UserFile> = {}): UserFile {
  return {
    id: 'file_report',
    name: 'report.pdf',
    url: '/api/files/serve/s3/execution%2Fws%2Fwf%2Frun%2Freport.pdf',
    size: 3,
    type: 'application/pdf',
    key: 'execution/ws/wf/run/report.pdf',
    ...overrides,
  }
}

function filesMap(files: UserFile[]): Map<string, UserFile> {
  return new Map(files.map((file) => [file.id, file]))
}

describe('getWorkflowRunFiles', () => {
  it("finds an oversized run's files, whose stored data was summarized, but not another run's", async () => {
    queueTableRows(workflowExecutionLogs, [
      {
        workspaceId: 'ws',
        workflowId: 'wf',
        executionId: 'run',
        status: 'completed',
        executionData: { executionDataTruncated: true },
        files: [runFile(), runFile({ id: 'file_other', key: 'execution/ws/wf/run-2/other.pdf' })],
      },
    ])

    const files = await getWorkflowRunFiles({ workflowId: 'wf', runId: 'run' })

    expect([...(files?.filesById.keys() ?? [])]).toEqual(['file_report'])
  })
})

describe('describeWorkflowRunFiles', () => {
  beforeEach(() => {
    mockDownloadFile.mockResolvedValue(Buffer.from('pdf'))
  })

  it('describes files without their storage key', async () => {
    const [descriptor] = await describeWorkflowRunFiles(filesMap([runFile()]), {
      workflowId: WORKFLOW_ID,
      runId: RUN_ID,
      includeBase64: false,
    })

    expect(descriptor).toEqual({
      id: 'file_report',
      name: 'report.pdf',
      size: 3,
      type: 'application/pdf',
      downloadPath: `/api/v2/workflows/${WORKFLOW_ID}/runs/${RUN_ID}/files/file_report`,
      base64: null,
    })
    expect(descriptor).not.toHaveProperty('key')
  })

  /**
   * The 413 must name the download path, so a caller that hits the ceiling is
   * told exactly how to get the bytes instead of being left stuck.
   */
  it('rejects a file above the inline ceiling and names its download path', async () => {
    await expect(
      describeWorkflowRunFiles(filesMap([runFile({ size: 17 * 1024 * 1024 })]), {
        workflowId: WORKFLOW_ID,
        runId: RUN_ID,
        includeBase64: true,
      })
    ).rejects.toMatchObject({
      code: 'payload_too_large',
      message: expect.stringContaining(
        `/api/v2/workflows/${WORKFLOW_ID}/runs/${RUN_ID}/files/file_report`
      ),
    })
    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  it('clamps a caller ceiling above the server limit', async () => {
    await expect(
      describeWorkflowRunFiles(filesMap([runFile({ size: 17 * 1024 * 1024 })]), {
        workflowId: WORKFLOW_ID,
        runId: RUN_ID,
        includeBase64: true,
        base64MaxBytes: 500 * 1024 * 1024,
      })
    ).rejects.toMatchObject({ code: 'payload_too_large' })
  })

  /**
   * The per-file ceiling bounds one file; without an aggregate ceiling a run with
   * many files multiplied it by the file count and the response was unbounded.
   */
  it('rejects an inline set whose total exceeds the response ceiling', async () => {
    const files = filesMap([
      runFile({ id: 'file_a', name: 'a.pdf', size: 9 * 1024 * 1024 }),
      runFile({ id: 'file_b', name: 'b.pdf', size: 9 * 1024 * 1024 }),
    ])

    await expect(
      describeWorkflowRunFiles(files, {
        workflowId: WORKFLOW_ID,
        runId: RUN_ID,
        includeBase64: true,
      })
    ).rejects.toMatchObject({
      code: 'payload_too_large',
      message: expect.stringContaining(
        `/api/v2/workflows/${WORKFLOW_ID}/runs/${RUN_ID}/files/file_b`
      ),
    })
    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  /** A recorded size that understates the object must not slip past the ceiling. */
  it('rejects when the bytes actually read exceed the response ceiling', async () => {
    mockDownloadFile.mockResolvedValue(Buffer.alloc(9 * 1024 * 1024))
    const files = filesMap([
      runFile({ id: 'file_a', name: 'a.pdf', size: 1 }),
      runFile({ id: 'file_b', name: 'b.pdf', size: 1 }),
    ])

    await expect(
      describeWorkflowRunFiles(files, {
        workflowId: WORKFLOW_ID,
        runId: RUN_ID,
        includeBase64: true,
      })
    ).rejects.toMatchObject({ code: 'payload_too_large' })
  })

  /**
   * Retention sweeps a run's objects while its log row remains, so asking a
   * settled run for its inline files can reach an object that is gone. That is
   * an absent object, not a server fault — propagating the provider error would
   * render a 500 for a well-formed request.
   */
  it.each(['NoSuchKey', 'BlobNotFound', 'NotFound'])(
    'reports a swept object (%s) as not found rather than a fault',
    async (name) => {
      mockDownloadFile.mockRejectedValueOnce(Object.assign(new Error('gone'), { name }))

      await expect(
        describeWorkflowRunFiles(filesMap([runFile({ name: 'report.pdf' })]), {
          workflowId: WORKFLOW_ID,
          runId: RUN_ID,
          includeBase64: true,
        })
      ).rejects.toMatchObject({ code: 'not_found' })
    }
  )

  /** A missing bucket is a misconfiguration worth alerting on, not an absent file. */
  it('propagates a storage outage rather than reporting it as not found', async () => {
    mockDownloadFile.mockRejectedValueOnce(new Error('s3 unavailable'))

    await expect(
      describeWorkflowRunFiles(filesMap([runFile()]), {
        workflowId: WORKFLOW_ID,
        runId: RUN_ID,
        includeBase64: true,
      })
    ).rejects.toThrow('s3 unavailable')
  })

  it('bounds how many inline reads are in flight at once', async () => {
    let inFlight = 0
    let peak = 0
    mockDownloadFile.mockImplementation(async () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await Promise.resolve()
      inFlight -= 1
      return Buffer.from('pdf')
    })
    const files = filesMap(
      Array.from({ length: 20 }, (_, index) =>
        runFile({ id: `file_${index}`, name: `${index}.pdf`, size: 3 })
      )
    )

    await describeWorkflowRunFiles(files, {
      workflowId: WORKFLOW_ID,
      runId: RUN_ID,
      includeBase64: true,
    })

    expect(mockDownloadFile).toHaveBeenCalledTimes(20)
    expect(peak).toBeLessThanOrEqual(4)
  })
})
