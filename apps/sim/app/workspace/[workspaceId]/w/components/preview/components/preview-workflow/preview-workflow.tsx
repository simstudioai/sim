'use client'

import { type CSSProperties, useEffect, useMemo, useRef } from 'react'
import {
  ConnectionLineType,
  type Edge,
  type EdgeTypes,
  type Node,
  type NodeTypes,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'

import { cn } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import {
  BLOCK_Z_BASE,
  CANVAS_Z_INDEX_MODE,
  CONTAINER_CHILD_Z_BASE,
  EDGE_Z_BASE,
  getEdgeZIndexForTarget,
  sortNodesParentsFirst,
  useCanvasColorMode,
} from '@sim/workflow-renderer'
import { normalizeWorkflowEdgeHandles } from '@sim/workflow-types/workflow'
import type { CanvasPort } from '@/lib/workflows/blocks/canvas-ports'
import type { BlockDiffStatus, EdgeDiffStatus } from '@/lib/workflows/comparison'
import { SUBFLOW_CHILD_NODE_CLASS } from '@/app/workspace/[workspaceId]/w/[workflowId]/utils'
import { PreviewBlock } from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-workflow/components/block'
import { PreviewSubflow } from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-workflow/components/subflow'
import { getPreviewBlockDimensions } from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-workflow/preview-dimensions'
import { PreviewEdge } from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-workflow/preview-edge'
import { PreviewScope } from '@/app/workspace/[workspaceId]/w/components/preview/preview-scope'
import { useWorkflowMap } from '@/hooks/queries/workflows'
import type { BlockState, WorkflowState } from '@/stores/workflows/workflow/types'
import '@/app/workspace/[workspaceId]/w/components/preview/components/preview-workflow/preview-workflow.css'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'

const logger = createLogger('PreviewWorkflow')

/** Finds the leftmost block ID, excluding subflow containers. */
export function getLeftmostBlockId(workflowState: WorkflowState | null | undefined): string | null {
  if (!workflowState?.blocks) return null

  let leftmostId: string | null = null
  let minX = Number.POSITIVE_INFINITY

  for (const [blockId, block] of Object.entries(workflowState.blocks)) {
    if (!block || block.type === 'loop' || block.type === 'parallel') continue
    const x = block.position?.x ?? Number.POSITIVE_INFINITY
    if (x < minX) {
      minX = x
      leftmostId = blockId
    }
  }

  return leftmostId
}

/** Calculates nesting depth, handling nested subflows. */
function calculateNestingDepth(
  block: BlockState,
  blocks: Record<string, BlockState>,
  visited: Set<string> = new Set()
): number {
  const parentId = block.data?.parentId
  if (!parentId) return 0
  if (visited.has(parentId)) return 0

  const parentBlock = blocks[parentId]
  if (!parentBlock) {
    logger.warn('Parent block not found for child block')
    return 0
  }

  visited.add(parentId)
  return 1 + calculateNestingDepth(parentBlock, blocks, visited)
}

interface PreviewWorkflowProps {
  workflowState: WorkflowState
  workspaceId?: string
  className?: string
  height?: string | number
  width?: string | number
  isPannable?: boolean
  defaultPosition?: { x: number; y: number }
  defaultZoom?: number
  fitPadding?: number
  onNodeClick?: (blockId: string, mousePosition: { x: number; y: number }) => void
  /** Callback when a node is right-clicked */
  onNodeContextMenu?: (blockId: string, mousePosition: { x: number; y: number }) => void
  /** Callback when the canvas (empty area) is clicked */
  onPaneClick?: () => void
  /** Cursor style to show when hovering the canvas */
  cursorStyle?: 'default' | 'pointer' | 'grab'
  /** Currently selected block ID for highlighting */
  selectedBlockId?: string | null
  /** Skips expensive subblock computations for thumbnails/template previews */
  lightweight?: boolean
  /** Per-block comparison status, keyed by block id, when previewing a version diff */
  blockDiffStatus?: Record<string, BlockDiffStatus>
  /** Per-edge comparison status, keyed by edge id, when previewing a version diff */
  edgeDiffStatus?: Record<string, EdgeDiffStatus>
  /** Sub-block ids that changed on a modified block, keyed by block id */
  changedFieldsByBlock?: Record<string, string[]>
  removedPortsByBlock?: Record<string, CanvasPort[]>
}

/** Preview node types using minimal, hook-free components. */
const previewNodeTypes: NodeTypes = {
  workflowBlock: PreviewBlock,
  noteBlock: PreviewBlock,
  subflowNode: PreviewSubflow,
}

const edgeTypes: EdgeTypes = {
  default: PreviewEdge,
  workflowEdge: PreviewEdge,
}

interface FitViewOnChangeProps {
  nodeIds: string
  fitPadding: number
  containerRef: React.RefObject<HTMLDivElement | null>
}

/** Calls fitView on node changes or container resize. */
function FitViewOnChange({ nodeIds, fitPadding, containerRef }: FitViewOnChangeProps) {
  const { fitView } = useReactFlow()
  const lastNodeIdsRef = useRef<string | null>(null)

  useEffect(() => {
    if (!nodeIds.length) return
    const shouldFit = lastNodeIdsRef.current !== nodeIds
    if (!shouldFit) return
    lastNodeIdsRef.current = nodeIds

    const timeoutId = setTimeout(() => {
      fitView({ padding: fitPadding, duration: 200 })
    }, 50)
    return () => clearTimeout(timeoutId)
  }, [nodeIds, fitPadding, fitView])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let timeoutId: ReturnType<typeof setTimeout> | null = null

    const resizeObserver = new ResizeObserver(() => {
      if (timeoutId) clearTimeout(timeoutId)
      timeoutId = setTimeout(() => {
        fitView({ padding: fitPadding, duration: 150 })
      }, 100)
    })

    resizeObserver.observe(container)
    return () => {
      if (timeoutId) clearTimeout(timeoutId)
      resizeObserver.disconnect()
    }
  }, [containerRef, fitPadding, fitView])

  return null
}

/** Readonly workflow visualization. */
export function PreviewWorkflow({ workspaceId, ...props }: PreviewWorkflowProps) {
  return (
    <PreviewScope workspaceId={workspaceId}>
      <PreviewWorkflowContent {...props} />
    </PreviewScope>
  )
}

function PreviewWorkflowContent({
  workflowState,
  className,
  height = '100%',
  width = '100%',
  isPannable = true,
  defaultPosition,
  defaultZoom = 0.8,
  fitPadding = 0.25,
  onNodeClick,
  onNodeContextMenu,
  onPaneClick,
  cursorStyle = 'grab',
  selectedBlockId,
  lightweight = false,
  blockDiffStatus,
  edgeDiffStatus,
  changedFieldsByBlock,
  removedPortsByBlock,
}: Omit<PreviewWorkflowProps, 'workspaceId'>) {
  const { workspaceId } = useWorkflowScope()
  const {
    data: workflowMap = {},
    isSuccess: isWorkflowMapLoaded,
    isPlaceholderData: isWorkflowMapPlaceholderData,
  } = useWorkflowMap(workspaceId)
  // Ready only on a successful, non-placeholder load — an errored or stale
  // placeholder map must not mislabel valid workflows as deleted.
  const workflowLabelsReady = isWorkflowMapLoaded && !isWorkflowMapPlaceholderData
  const containerRef = useRef<HTMLDivElement>(null)
  const colorMode = useCanvasColorMode()
  const nodeTypes = previewNodeTypes
  const isValidWorkflowState = workflowState?.blocks && workflowState.edges

  const blocksStructure = useMemo(() => {
    if (!isValidWorkflowState) return { count: 0, ids: '' }
    return {
      count: Object.keys(workflowState.blocks || {}).length,
      ids: Object.keys(workflowState.blocks || {}).join(','),
    }
  }, [workflowState.blocks, isValidWorkflowState])

  const loopsStructure = useMemo(() => {
    if (!isValidWorkflowState) return { count: 0, ids: '' }
    return {
      count: Object.keys(workflowState.loops || {}).length,
      ids: Object.keys(workflowState.loops || {}).join(','),
    }
  }, [workflowState.loops, isValidWorkflowState])

  const parallelsStructure = useMemo(() => {
    if (!isValidWorkflowState) return { count: 0, ids: '' }
    return {
      count: Object.keys(workflowState.parallels || {}).length,
      ids: Object.keys(workflowState.parallels || {}).join(','),
    }
  }, [workflowState.parallels, isValidWorkflowState])

  const edgesStructure = useMemo(() => {
    if (!isValidWorkflowState) return { count: 0, ids: '' }
    return {
      count: workflowState.edges?.length || 0,
      ids: workflowState.edges?.map((e) => e.id).join(',') || '',
    }
  }, [workflowState.edges, isValidWorkflowState])

  /**
   * Blocks that already route failures somewhere, as a content key.
   *
   * Such a block keeps its error port whatever its own flag says — React Flow
   * drops an edge whose handle never mounts. A string rather than a Set so a
   * re-received edges array with the same content does not rebuild every node.
   * The raw handle is safe to test: `normalizeWorkflowEdgeHandles` only rewrites
   * the side-anchored source ids, never `error`.
   */
  const errorSourceBlockKey = useMemo(() => {
    const ids = new Set<string>()
    for (const edge of workflowState.edges ?? []) {
      if (
        edge.sourceHandle === 'error' &&
        (edgeDiffStatus?.[edge.id] !== 'removed' || blockDiffStatus?.[edge.source] === 'removed')
      )
        ids.add(edge.source)
    }
    return [...ids].sort().join(',')
  }, [workflowState.edges, edgeDiffStatus, blockDiffStatus])

  const nodes: Node[] = useMemo(() => {
    if (!isValidWorkflowState) return []

    const nodeArray: Node[] = []
    const blocksWithErrorEdge = new Set(errorSourceBlockKey ? errorSourceBlockKey.split(',') : [])

    Object.entries(workflowState.blocks || {}).forEach(([blockId, block]) => {
      if (!block || !block.type) {
        logger.warn(`Skipping invalid block: ${blockId}`)
        return
      }

      const parentId = block.data?.parentId
      const nestingDepth = calculateNestingDepth(block, workflowState.blocks)

      if (block.type === 'loop' || block.type === 'parallel') {
        const isSelected = selectedBlockId === blockId
        const dimensions = getPreviewBlockDimensions(
          block,
          workflowState.blocks,
          removedPortsByBlock
        )

        nodeArray.push({
          id: blockId,
          type: 'subflowNode',
          position: block.position,
          parentId,
          className: parentId ? SUBFLOW_CHILD_NODE_CLASS : undefined,
          extent: block.data?.extent || undefined,
          draggable: false,
          zIndex: nestingDepth,
          data: {
            ...block.data,
            name: block.name,
            width: dimensions.width,
            height: dimensions.height,
            kind: block.type as 'loop' | 'parallel',
            enabled: block.enabled ?? true,
            isPreviewSelected: isSelected,
            diffStatus: blockDiffStatus?.[blockId],
            removedPorts: removedPortsByBlock?.[blockId],
            lightweight,
          },
        })
        return
      }

      const isSelected = selectedBlockId === blockId

      const nodeType = block.type === 'note' ? 'noteBlock' : 'workflowBlock'

      nodeArray.push({
        id: blockId,
        type: nodeType,
        position: block.position,
        parentId,
        className: parentId ? SUBFLOW_CHILD_NODE_CLASS : undefined,
        extent: block.data?.extent || undefined,
        draggable: false,
        zIndex: parentId ? CONTAINER_CHILD_Z_BASE : BLOCK_Z_BASE,
        data: {
          type: block.type,
          name: block.name,
          workflowMap,
          workflowLabelsReady,
          isTrigger: block.triggerMode === true,
          horizontalHandles: block.horizontalHandles ?? false,
          enabled: block.enabled ?? true,
          isPreviewSelected: isSelected,
          subBlockValues: block.subBlocks,
          errorEnabled: block.errorEnabled === true,
          hasErrorConnection: blocksWithErrorEdge.has(blockId),
          lightweight,
          diffStatus: blockDiffStatus?.[blockId],
          changedFields: changedFieldsByBlock?.[blockId],
          removedPorts: removedPortsByBlock?.[blockId],
        },
      })
    })

    return sortNodesParentsFirst(nodeArray)
  }, [
    blocksStructure,
    loopsStructure,
    parallelsStructure,
    workflowState.blocks,
    isValidWorkflowState,
    selectedBlockId,
    workflowMap,
    workflowLabelsReady,
    errorSourceBlockKey,
    lightweight,
    blockDiffStatus,
    changedFieldsByBlock,
    removedPortsByBlock,
  ])

  const edges: Edge[] = useMemo(() => {
    if (!isValidWorkflowState) return []

    /*
     * Deployment versions and run snapshots are raw jsonb blobs that never
     * pass through `loadWorkflowFromNormalizedTables`, so unlike the editor
     * canvas their handles arrive un-canonicalized. React Flow drops an edge
     * whose handle matches no mounted handle, so without this the preview
     * renders the cards with no lines between them.
     */
    /*
     * Ghosts go first: edges sharing a z-index paint in array order, and a
     * Loop/Parallel target gives its live and removed edges the same one, so
     * order is what keeps a ghost under the live line into that container.
     */
    const ordered = normalizeWorkflowEdgeHandles(workflowState.edges)
    const edgesInPaintOrder = [
      ...ordered.filter((edge) => edgeDiffStatus?.[edge.id] === 'removed'),
      ...ordered.filter((edge) => edgeDiffStatus?.[edge.id] !== 'removed'),
    ]
    return edgesInPaintOrder.map((edge) => {
      const isErrorEdge = edge.sourceHandle === 'error'
      const isGhost = edgeDiffStatus?.[edge.id] === 'removed'
      /* A ghost sits under every live line so a rewired port shows the new edge on top. */
      const baseZIndex = isGhost ? EDGE_Z_BASE - 1 : isErrorEdge ? EDGE_Z_BASE + 2 : EDGE_Z_BASE
      const targetBlock = workflowState.blocks[edge.target]
      const targetContainerZIndex =
        targetBlock?.type === 'loop' || targetBlock?.type === 'parallel'
          ? calculateNestingDepth(targetBlock, workflowState.blocks)
          : undefined

      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.sourceHandle,
        targetHandle: edge.targetHandle,
        data: {
          ...(edgeDiffStatus?.[edge.id] ? { diffStatus: edgeDiffStatus[edge.id] } : {}),
          sourceHandle: edge.sourceHandle,
        },
        /* Inside the shared edge band, so a line clears the opaque container it
           crosses and still passes behind cards; an error edge draws over a plain
           one. A Loop/Parallel target overrides that ordering so its node paints
           over the incoming segment. */
        zIndex: getEdgeZIndexForTarget(baseZIndex, targetContainerZIndex),
      }
    })
  }, [
    edgesStructure,
    workflowState.blocks,
    workflowState.edges,
    isValidWorkflowState,
    edgeDiffStatus,
  ])

  if (!isValidWorkflowState) {
    return (
      <div
        style={{ height, width }}
        className='flex items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-sm text-[var(--text-muted)]'
      >
        Preview not available
      </div>
    )
  }

  return (
    <ReactFlowProvider>
      <div
        ref={containerRef}
        style={
          {
            height,
            width,
            backgroundColor: 'var(--bg)',
            '--preview-cursor': cursorStyle,
          } as CSSProperties
        }
        className={cn('preview-mode', onNodeClick && 'interactive-nodes', className)}
        data-preview-grab={cursorStyle === 'grab' ? '' : undefined}
      >
        <ReactFlow
          colorMode={colorMode}
          zIndexMode={CANVAS_Z_INDEX_MODE}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          connectionLineType={ConnectionLineType.SmoothStep}
          fitView
          fitViewOptions={{ padding: fitPadding }}
          panOnScroll={isPannable}
          panOnDrag={isPannable}
          zoomOnScroll={false}
          draggable={false}
          defaultViewport={{
            x: defaultPosition?.x ?? 0,
            y: defaultPosition?.y ?? 0,
            zoom: defaultZoom ?? 1,
          }}
          minZoom={0.1}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
          elementsSelectable={false}
          nodesDraggable={false}
          nodesConnectable={false}
          onNodeClick={
            onNodeClick
              ? (event, node) => {
                  logger.debug('Node clicked:', { nodeId: node.id, event })
                  onNodeClick(node.id, { x: event.clientX, y: event.clientY })
                }
              : undefined
          }
          onNodeContextMenu={
            onNodeContextMenu
              ? (event, node) => {
                  event.preventDefault()
                  event.stopPropagation()
                  onNodeContextMenu(node.id, { x: event.clientX, y: event.clientY })
                }
              : undefined
          }
          onPaneClick={onPaneClick}
          className='[--xy-background-color:var(--bg)]'
        />
        <FitViewOnChange
          nodeIds={blocksStructure.ids}
          fitPadding={fitPadding}
          containerRef={containerRef}
        />
      </div>
    </ReactFlowProvider>
  )
}
