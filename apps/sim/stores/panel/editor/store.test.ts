/**
 * The Variables tab covers the editor in the right panel. Failure mode: "Open Editor" or "Rename"
 * on the block that is already the editor's leaves Variables showing, since nothing it watches
 * changed. And the search panel re-publishes its target on most renders: failure mode, every
 * re-publish of the same match forces the Editor tab over the one the person chose.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { useVariablesModalStore } from '@/stores/modals/variables/store'
import {
  type ActiveSearchTarget,
  usePanelEditorSearchStore,
  usePanelEditorStore,
} from '@/stores/panel/editor/store'
import { usePanelStore } from '@/stores/panel/store'

describe('usePanelEditorStore.setCurrentBlockId', () => {
  beforeEach(() => {
    usePanelEditorStore.setState({ currentBlockId: 'block-1' })
    usePanelStore.getState().setActiveTab('editor')
    useVariablesModalStore.getState().setIsOpen(true)
  })

  it('takes the panel off Variables when it targets the block already open', () => {
    usePanelEditorStore.getState().setCurrentBlockId('block-1')

    expect(useVariablesModalStore.getState().isOpen).toBe(false)
    expect(usePanelStore.getState().activeTab).toBe('editor')
  })

  it('leaves Variables open when the selection clears', () => {
    usePanelEditorStore.getState().setCurrentBlockId(null)

    expect(useVariablesModalStore.getState().isOpen).toBe(true)
  })
})

describe('usePanelEditorSearchStore.setActiveSearchTarget', () => {
  const target = (matchId: string): ActiveSearchTarget => ({
    matchId,
    blockId: 'block-1',
    subBlockId: 'prompt',
    canonicalSubBlockId: 'prompt',
    valuePath: [],
    kind: 'text',
    targetKind: 'subblock',
    subBlockType: 'long-input',
    rawValue: 'hello',
    searchText: 'hello',
    query: 'hel',
  })

  beforeEach(() => {
    usePanelEditorSearchStore.setState({ activeSearchTarget: target('match-1') })
    usePanelStore.getState().setActiveTab('toolbar')
  })

  it('keeps the chosen tab when the same match is published again', () => {
    usePanelEditorSearchStore
      .getState()
      .setActiveSearchTarget({ ...target('match-1'), query: 'hell' })

    expect(usePanelStore.getState().activeTab).toBe('toolbar')
  })

  it('opens the Editor tab for a new match', () => {
    usePanelEditorSearchStore.getState().setActiveSearchTarget(target('match-2'))

    expect(usePanelStore.getState().activeTab).toBe('editor')
  })
})
