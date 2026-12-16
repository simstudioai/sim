'use client'

import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { ControlRow } from '@sim/emcn/button/control-row'
import { useShallow } from 'zustand/react/shallow'
import {
  captureEvent,
  PANEL_WIDTH,
  usePanelStore,
  usePostHog,
  useVariablesModalStore,
  useWorkflowScope,
} from '@/app/(product)/_lib/data/workflows'
import { CodeTab } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/code-tab/code-tab'
import { EditorPanel } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/editor-panel/editor-panel'
import { ResizeHandle } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/resize-handle/resize-handle'
import styles from '@/app/(product)/workspace/[workspaceId]/workflows/_components/right-panel/right-panel.module.css'
import {
  Toolbar,
  type ToolbarRef,
} from '@/app/(product)/workspace/[workspaceId]/workflows/_components/toolbar/toolbar'

/** The panel's tabs. Variables live here rather than in the legacy floating window. */
type RightPanelTab = 'toolbar' | 'editor' | 'code' | 'variables'

const TABS: readonly { id: RightPanelTab; label: string }[] = [
  { id: 'toolbar', label: 'Toolbar' },
  { id: 'editor', label: 'Editor' },
  { id: 'code', label: 'Code' },
  { id: 'variables', label: 'Variables' },
]

/** The legacy clamp: at least the minimum, at most 40% of the window. */
function clampPanelWidth(width: number) {
  const maxWidth = Math.max(PANEL_WIDTH.MIN, window.innerWidth * PANEL_WIDTH.MAX_PERCENTAGE)
  return Math.min(Math.max(width, PANEL_WIDTH.MIN), maxWidth)
}

/**
 * The tab the panel shows. The panel store keeps Toolbar, Editor or Code as legacy does (selecting a
 * block opens the Editor); the legacy variables window's open flag stands for the Variables tab, so
 * the canvas menu's Variables command still opens it. A stored Copilot tab, removed here, reads as
 * the Toolbar.
 */
export function useRightPanelTab(): [RightPanelTab, (tab: RightPanelTab) => void] {
  const { storedTab, setActiveTab } = usePanelStore(
    useShallow((state) => ({ storedTab: state.activeTab, setActiveTab: state.setActiveTab }))
  )
  const { variablesOpen, setVariablesOpen } = useVariablesModalStore(
    useShallow((state) => ({ variablesOpen: state.isOpen, setVariablesOpen: state.setIsOpen }))
  )
  const current: RightPanelTab = variablesOpen
    ? 'variables'
    : storedTab === 'editor' || storedTab === 'code'
      ? storedTab
      : 'toolbar'
  const select = (tab: RightPanelTab) => {
    if (tab === 'variables') {
      setVariablesOpen(true)
      return
    }
    setVariablesOpen(false)
    setActiveTab(tab)
  }
  return [current, select]
}

/** Width from the persisted panel store, painted onto the panel. */
function usePanelWidth(panelRef: RefObject<HTMLElement | null>) {
  const panelWidth = usePanelStore((state) => state.panelWidth)
  const setPanelWidth = usePanelStore((state) => state.setPanelWidth)
  useLayoutEffect(() => {
    panelRef.current?.style.setProperty('inline-size', `${clampPanelWidth(panelWidth)}px`)
  }, [panelRef, panelWidth])
  return { panelWidth, setPanelWidth }
}

interface RightPanelProps {
  toolbarRef: RefObject<ToolbarRef | null>
  /** The Variables tab's content, once that tab is built; empty until then. */
  variables?: ReactNode
}

/**
 * The editor's right panel: Toolbar, Editor, Code and Variables tabs over a resizable column. Every
 * tab stays mounted while hidden, as in legacy, so switching tabs keeps each one's state. Code mounts
 * the first time it shows and then stays: its draft subscriptions keep the source fresh while
 * hidden, and a session that never opens it pays for none of them.
 */
export function RightPanel({ toolbarRef, variables }: RightPanelProps) {
  const panelRef = useRef<HTMLElement>(null)
  const [current, setCurrent] = useRightPanelTab()
  const { workspaceId, workflowId } = useWorkflowScope()
  const posthog = usePostHog()
  const [hasOpenedCode, setHasOpenedCode] = useState(false)
  if (current === 'code' && !hasOpenedCode) setHasOpenedCode(true)
  const { panelWidth, setPanelWidth } = usePanelWidth(panelRef)
  const tabRefs = useRef<Map<RightPanelTab, HTMLButtonElement> | null>(null)
  tabRefs.current ??= new Map()
  const tabNodes = tabRefs.current

  const select = (tab: RightPanelTab) => {
    if (tab === 'code' && current !== 'code' && workflowId) {
      captureEvent(posthog, 'code_tab_opened', {
        workflow_id: workflowId,
        workspace_id: workspaceId,
      })
    }
    setCurrent(tab)
  }

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const index = TABS.findIndex((tab) => tab.id === current)
    const next = TABS[(index + (event.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]
    event.preventDefault()
    select(next.id)
    tabNodes.get(next.id)?.focus()
  }

  return (
    <aside ref={panelRef} className={styles.panel} aria-label='Workflow panel'>
      <ResizeHandle
        edge='inline-start'
        label='Resize panel'
        target={panelRef}
        value={panelWidth}
        clamp={clampPanelWidth}
        onCommit={setPanelWidth}
      />
      <div className={styles.tabs} role='tablist' aria-label='Panel' onKeyDown={onTabKeyDown}>
        {TABS.map((tab) => (
          <ControlRow
            key={tab.id}
            label={tab.label}
            render={
              <button
                ref={(node) => {
                  if (node) tabNodes.set(tab.id, node)
                  else tabNodes.delete(tab.id)
                }}
                type='button'
                role='tab'
                id={`workflow-panel-tab-${tab.id}`}
                aria-selected={current === tab.id}
                aria-controls={`workflow-panel-${tab.id}`}
                tabIndex={current === tab.id ? 0 : -1}
                onClick={() => select(tab.id)}
              />
            }
          />
        ))}
      </div>
      <div
        className={styles.pane}
        role='tabpanel'
        id='workflow-panel-toolbar'
        aria-labelledby='workflow-panel-tab-toolbar'
        hidden={current !== 'toolbar'}
      >
        <Toolbar ref={toolbarRef} isActive={current === 'toolbar'} />
      </div>
      <div
        className={styles.pane}
        role='tabpanel'
        id='workflow-panel-editor'
        aria-labelledby='workflow-panel-tab-editor'
        hidden={current !== 'editor'}
      >
        <EditorPanel />
      </div>
      <div
        className={styles.pane}
        role='tabpanel'
        id='workflow-panel-code'
        aria-labelledby='workflow-panel-tab-code'
        hidden={current !== 'code'}
      >
        {hasOpenedCode && <CodeTab isActive={current === 'code'} />}
      </div>
      <div
        className={styles.pane}
        role='tabpanel'
        id='workflow-panel-variables'
        aria-labelledby='workflow-panel-tab-variables'
        hidden={current !== 'variables'}
      >
        {variables}
      </div>
    </aside>
  )
}
