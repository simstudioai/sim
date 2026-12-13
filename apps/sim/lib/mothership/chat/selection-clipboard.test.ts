import { describe, expect, it } from 'vitest'
import {
  attachSelectionContextToClipboard,
  readSelectionContextFromClipboard,
  SIM_SELECTION_MIME,
} from '@/lib/mothership/chat/selection-clipboard'
import type { ChatContext } from '@/stores/panel'

/** Minimal DataTransfer stand-in (jsdom-free node env). */
function fakeClipboard(initial: Record<string, string> = {}) {
  const store: Record<string, string> = { ...initial }
  return {
    setData: (type: string, value: string) => {
      store[type] = value
    },
    getData: (type: string) => store[type] ?? '',
  } as unknown as DataTransfer
}

const fileSelection: ChatContext = {
  kind: 'file_selection',
  fileId: 'wf_1',
  fileName: 'notes.md',
  label: 'notes.md:2-4',
  text: 'the exact passage',
  startLine: 2,
  endLine: 4,
}

function selectionPayload(context: unknown, sourceWorkspaceId = 'ws-1'): string {
  return JSON.stringify({ version: 1, sourceWorkspaceId, context })
}

describe('selection clipboard codec', () => {
  it('round-trips a file selection through the custom MIME type', () => {
    const dt = fakeClipboard()
    attachSelectionContextToClipboard(dt, fileSelection, 'ws-1')
    expect(dt.getData(SIM_SELECTION_MIME)).toContain('file_selection')
    expect(readSelectionContextFromClipboard(dt, 'ws-1')).toEqual(fileSelection)
  })

  it('rejects cross-workspace and legacy selection payloads', () => {
    expect(
      readSelectionContextFromClipboard(
        fakeClipboard({ [SIM_SELECTION_MIME]: selectionPayload(fileSelection) }),
        'ws-2'
      )
    ).toBeNull()
    expect(
      readSelectionContextFromClipboard(
        fakeClipboard({ [SIM_SELECTION_MIME]: JSON.stringify(fileSelection) }),
        'ws-1'
      )
    ).toBeNull()
  })

  it('returns null on malformed JSON', () => {
    expect(
      readSelectionContextFromClipboard(
        fakeClipboard({ [SIM_SELECTION_MIME]: '{not json' }),
        'ws-1'
      )
    ).toBeNull()
  })
})
