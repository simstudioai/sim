import { describe, expect, it } from 'vitest'
import { stepDocPreviewBinary } from '@/components/file-viewer/use-doc-preview-binary'

function buffer(byte: number): ArrayBuffer {
  return new Uint8Array([byte]).buffer
}

describe('stepDocPreviewBinary', () => {
  it('ignores the prior-file placeholder on a file change (no cross-file bleed)', () => {
    const priorFileBytes = buffer(1)
    const step = stepDocPreviewBinary({
      fileChanged: true,
      data: priorFileBytes,
      isPlaceholderData: true,
      error: null,
      hasCommittedContent: true,
      prevHasResolvedForFile: true,
      prevLastGood: priorFileBytes,
    })

    expect(step.resolved.state).toBe('loading')
    expect(step.resolved.data).toBeNull()
    expect(step.hasResolvedForFile).toBe(false)
    expect(step.lastGood).toBeNull()
  })
})
