'use client'

import { type FocusEvent, type MouseEvent, useMemo } from 'react'
import {
  Avatar,
  chipHoverSurfaceClass,
  cn,
  focusRingClass,
  focusRingOutsetClass,
  OverflowText,
  Tooltip,
} from '@sim/emcn'
import { ArrowUpRight, ChevronRight, Minus, Plus } from '@sim/emcn/icons'
import {
  BLOCK_DIMENSIONS,
  CONNECTION_KNOB_PEAK_PX,
  useCanvasColorMode,
  WorkflowBlockBorder,
  type WorkflowBorderPort,
} from '@sim/workflow-renderer'
import {
  BaseEdge,
  type Edge,
  type EdgeProps,
  type FitViewOptions,
  Handle,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  useReactFlow,
  useStore,
  useStoreApi,
} from '@xyflow/react'
import Link from 'next/link'
import { CanvasToolbar, CanvasToolbarButton } from '@/components/canvas-toolbar'
import type { ChartBranch, PersonSummary } from '@/lib/api/contracts/people'
import { organizationRoutes } from '@/lib/navigation/paths'

import '@xyflow/react/dist/style.css'

type CardData = {
  person: PersonSummary
  focused: boolean
  /** The card's footer: a manager's level, or anyone else's department when recorded. */
  label: string
  reportCount?: number
  ports: WorkflowBorderPort[]
  profileUrl: string
  onFocus: (id: string, event: MouseEvent<HTMLButtonElement>) => void
}
type CardNode = Node<CardData, 'person'>
type TeamNode = Node<{ label: string }, 'team'>
const PORT_POSITIONS = {
  top: Position.Top,
  bottom: Position.Bottom,
  left: Position.Left,
  right: Position.Right,
} as const
const WIDTH = BLOCK_DIMENSIONS.FIXED_WIDTH
const HEIGHT = BLOCK_DIMENSIONS.MIN_HEIGHT
const LEVEL = HEIGHT + 48
const GAP = 24
const TEAM_PADDING = 16
const TEAM_HEADER = 32
/** Rows of reports the first view fits; a larger team continues below, reached by scrolling. */
const FIT_ROWS = 5
/** The same for a single column, where fitting more rows would shrink a phone's cards past reading. */
const FIT_ROWS_SINGLE_COLUMN = 2
/** Managers above the person in focus that the first view fits; the rest of the chain is above. */
const FIT_MANAGERS = 1

function relationLabel(depth: number) {
  if (depth === 1) return 'Manager'
  if (depth === 2) return 'Skip-level manager'
  return `${depth} levels up`
}

/**
 * Pans a card into view when keyboard focus reaches it. The chart turns off React Flow's own
 * node focus, so without this, tabbing walks through cards below the fitted rows unseen.
 */
function useRevealOnFocus(x: number, y: number) {
  const store = useStoreApi()
  return (event: FocusEvent<HTMLElement>) => {
    // A press focuses the card too, and moving it before the release would lose the click.
    if (!event.currentTarget.matches(':focus-visible')) return
    // Judged from the viewport, not the element's box: focusing scrolls the pane to the card
    // natively before React Flow resets that scroll, so the box reads as visible.
    const { width, height, transform, setCenter } = store.getState()
    const [panX, panY, zoom] = transform
    const left = x * zoom + panX
    const top = y * zoom + panY
    const visible =
      left >= 0 && top >= 0 && left + WIDTH * zoom <= width && top + HEIGHT * zoom <= height
    if (!visible) void setCenter(x + WIDTH / 2, y + HEIGHT / 2, { zoom })
  }
}

function PersonCard({ data, positionAbsoluteX, positionAbsoluteY }: NodeProps<CardNode>) {
  const { person, focused, label, reportCount, onFocus, profileUrl, ports } = data
  const reveal = useRevealOnFocus(positionAbsoluteX, positionAbsoluteY)
  const contents = (
    <>
      <WorkflowBlockBorder
        ports={ports}
        hasRing={false}
        ringStyles=''
        isSelected={focused}
        width={WIDTH}
        height={HEIGHT}
        bodyFill='var(--person-card-fill)'
        cursorSwellEnabled={false}
      />
      <span className='relative flex flex-1 items-center gap-2 px-3'>
        <Avatar size='md' name={person.name || person.email} src={person.image} aria-hidden />
        <span className={cn('flex min-w-0 flex-col gap-0.5', !focused && 'pr-5')}>
          <OverflowText
            label={person.name || person.email}
            focusTarget='nearest-interactive'
            className='text-sm text-[var(--text-primary)]'
          />
          <OverflowText
            label={person.title || person.email}
            className='text-sm text-[var(--text-muted)]'
          />
        </span>
      </span>
      <span className='relative mx-3 flex h-8 min-w-0 shrink-0 items-center justify-between gap-2 border-t border-[var(--border)] text-caption text-[var(--text-muted)]'>
        <OverflowText label={label} />
        <span className='flex shrink-0 items-center gap-1 text-[var(--text-primary)]'>
          {focused ? (
            <>
              View profile
              <ArrowUpRight className='size-3.5' />
            </>
          ) : (
            <>
              {reportCount === undefined
                ? 'Explore team'
                : `${reportCount} report${reportCount === 1 ? '' : 's'}`}
              <ChevronRight className='size-3.5' />
            </>
          )}
        </span>
      </span>
    </>
  )
  const actionClass = `nodrag pointer-events-auto relative flex size-full cursor-pointer flex-col rounded-2xl bg-[var(--person-card-fill)] text-left [--person-card-fill:var(--surface-2)] hover-hover:[--person-card-fill:var(--surface-3)] ${focusRingOutsetClass} [&_[data-workflow-block-border]_path]:pointer-events-none`
  return (
    <>
      {ports.map((port) => (
        <Handle
          key={port.id}
          type={port.side === Position.Bottom ? 'source' : 'target'}
          position={PORT_POSITIONS[port.side]}
          style={{ [port.side]: -CONNECTION_KNOB_PEAK_PX }}
          className='pointer-events-none size-0! min-h-0! min-w-0! border-0! opacity-0'
        />
      ))}
      {focused ? (
        <Link
          href={profileUrl}
          className={actionClass}
          onFocus={reveal}
          aria-label={`View profile for ${person.name}`}
        >
          {contents}
        </Link>
      ) : (
        <>
          <button
            type='button'
            className={actionClass}
            onFocus={reveal}
            onClick={(event) => onFocus(person.memberId, event)}
            aria-label={`Explore ${person.name}`}
          >
            {contents}
          </button>
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <Link
                href={profileUrl}
                className={cn(
                  'nodrag pointer-events-auto absolute top-2 right-2 flex size-6 items-center justify-center rounded-full text-[var(--text-icon)] transition-colors pointer-coarse:size-11',
                  chipHoverSurfaceClass,
                  focusRingClass
                )}
                prefetch={false}
                onFocus={reveal}
                aria-label={`Open ${person.name}'s profile`}
              >
                <ArrowUpRight className='size-3.5' />
              </Link>
            </Tooltip.Trigger>
            <Tooltip.Content side='top'>View profile</Tooltip.Content>
          </Tooltip.Root>
        </>
      )}
    </>
  )
}

/** The frame around a person's direct reports, which one reporting line joins to the person. */
function TeamFrame({ data }: NodeProps<TeamNode>) {
  return (
    <div className='pointer-events-none size-full rounded-2xl border border-[var(--border)] bg-[var(--surface-1)]'>
      <Handle
        type='target'
        position={Position.Top}
        className='pointer-events-none size-0! min-h-0! min-w-0! border-0! opacity-0'
      />
      <div className='flex h-8 items-center px-4 text-caption text-[var(--text-muted)]'>
        {data.label}
      </div>
    </div>
  )
}

/** A straight drop: everything a line joins is centered on the person in focus. */
function ReportingLine({ sourceX, sourceY, targetY }: EdgeProps) {
  return (
    <BaseEdge
      path={`M ${sourceX} ${sourceY} V ${targetY}`}
      className='stroke-[var(--text-placeholder)]! stroke-[1.5]!'
      interactionWidth={0}
    />
  )
}

const NODE_TYPES = { person: PersonCard, team: TeamFrame }
const EDGE_TYPES = { reporting: ReportingLine }
const MIN_ZOOM = 0.35
const MAX_ZOOM = 1.6
const FIT = { padding: 0.12, minZoom: 0.45, maxZoom: 1 }

interface ChartControlsProps {
  /** The view the chart opened on, so fitting a large team can't push the person in focus off-screen. */
  fit: FitViewOptions
}

function ChartControls({ fit }: ChartControlsProps) {
  const { zoomIn, zoomOut, fitView } = useReactFlow()
  const zoom = useStore((state) => state.transform[2])
  return (
    <CanvasToolbar fitLabel='Fit chart' onFit={() => void fitView(fit)}>
      <CanvasToolbarButton
        label='Zoom out'
        icon={Minus}
        disabled={zoom <= MIN_ZOOM}
        onClick={() => void zoomOut()}
      />
      <CanvasToolbarButton
        label='Zoom in'
        icon={Plus}
        disabled={zoom >= MAX_ZOOM}
        onClick={() => void zoomIn()}
      />
    </CanvasToolbar>
  )
}

interface ChartCanvasProps {
  profileQuery: string
  organizationId: string
  branch: ChartBranch
  /** The most report cards in one row. */
  columns: number
  onFocus: CardData['onFocus']
}

export function ChartCanvas({
  organizationId,
  branch,
  columns,
  onFocus,
  profileQuery,
}: ChartCanvasProps) {
  const colorMode = useCanvasColorMode()
  const { person, reports, chain, totalReports } = branch
  const { nodes, edges, fit } = useMemo(() => {
    const routes = organizationRoutes(organizationId)
    const nodes: (CardNode | TeamNode)[] = []
    const edges: Edge[] = []
    const fitIds: string[] = [person.memberId]
    function addCard(
      member: PersonSummary,
      label: string,
      x: number,
      y: number,
      sides: Position[],
      reportCount?: number
    ) {
      nodes.push({
        id: member.memberId,
        type: 'person',
        position: { x, y },
        width: WIDTH,
        height: HEIGHT,
        data: {
          person: member,
          focused: member.memberId === person.memberId,
          label,
          ports: sides.map((side) => ({
            id: side,
            side,
            position: 'center',
            plateau: 14,
            hoverAmplitude: 1,
            magnetizable: false,
          })),
          profileUrl: `${routes.person(member.memberId)}${profileQuery}`,
          reportCount,
          onFocus,
        },
      })
    }
    function connect(source: string, target: string) {
      edges.push({ id: `${source}/${target}`, source, target, type: 'reporting' })
    }

    // Tab and screen reader order follow node order, so cards are added from the top down.
    for (let i = chain.length - 1; i >= 0; i--) {
      const manager = chain[i]
      addCard(
        manager,
        relationLabel(i + 1),
        -WIDTH / 2,
        -(i + 1) * LEVEL,
        i + 1 < chain.length ? [Position.Top, Position.Bottom] : [Position.Bottom]
      )
      connect(manager.memberId, chain[i - 1]?.memberId ?? person.memberId)
      if (i < FIT_MANAGERS) fitIds.push(manager.memberId)
    }

    addCard(person, person.department || 'In focus', -WIDTH / 2, 0, [
      ...(chain.length ? [Position.Top] : []),
      ...(reports.length ? [Position.Bottom] : []),
    ])

    if (reports.length) {
      const perRow = Math.min(columns, reports.length)
      const gridWidth = perRow * WIDTH + (perRow - 1) * GAP
      const rows = Math.ceil(reports.length / perRow)
      const fitRows = columns === 1 ? FIT_ROWS_SINGLE_COLUMN : FIT_ROWS
      const teamId = `${person.memberId}/team`
      const left = -gridWidth / 2
      nodes.push({
        id: teamId,
        type: 'team',
        position: { x: left - TEAM_PADDING, y: LEVEL },
        width: gridWidth + TEAM_PADDING * 2,
        height: TEAM_HEADER + rows * HEIGHT + (rows - 1) * GAP + TEAM_PADDING,
        zIndex: -1,
        data: {
          label: `${totalReports} direct report${totalReports === 1 ? '' : 's'}`,
        },
      })
      connect(person.memberId, teamId)
      reports.forEach((report, i) => {
        const row = Math.floor(i / perRow)
        addCard(
          report,
          report.department || 'Direct report',
          left + (i % perRow) * (WIDTH + GAP),
          LEVEL + TEAM_HEADER + row * (HEIGHT + GAP),
          [],
          report.reportCount
        )
        if (row < fitRows) fitIds.push(report.memberId)
      })
    }
    return { nodes, edges, fit: { ...FIT, nodes: fitIds.map((id) => ({ id })) } }
  }, [organizationId, person, chain, reports, totalReports, columns, profileQuery, onFocus])

  return (
    <div className='relative min-h-0 flex-1 bg-[var(--bg)]'>
      <ReactFlow
        colorMode={colorMode}
        className='[--xy-background-color:var(--bg)]'
        aria-label='Organization chart'
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        proOptions={{ hideAttribution: true }}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        fitView
        fitViewOptions={fit}
        panOnScroll
        // Cards pan the chart when dragged; a press that slips a few pixels still selects.
        paneClickDistance={4}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        zoomOnDoubleClick={false}
        deleteKeyCode={null}
      >
        <ChartControls fit={fit} />
      </ReactFlow>
    </div>
  )
}
