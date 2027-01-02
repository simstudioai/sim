'use client'

import {
  Chip,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@sim/emcn'
import { ChevronDown, ChevronLeft, ChevronRight, SelectAll, ZoomIn, ZoomOut } from '@sim/emcn/icons'
import {
  FileControls,
  useFileControlsEdge,
  useFileControlsHosted,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-controls'
import { FindChip } from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-find'

interface PreviewNavigationControls {
  current: number
  total: number
  label: string
  onPrevious: () => void
  onNext: () => void
}

interface PreviewZoomControls {
  label: string
  onZoomOut: () => void
  onZoomIn: () => void
  canZoomOut?: boolean
  canZoomIn?: boolean
  /** Scales the file back to fit its pane. */
  onFit: () => void
}

interface PreviewToolbarProps {
  /** Opens the file's find, as Cmd/Ctrl+F does. Shown in the host's bar only, like every file's find chip. */
  onFind?: () => void
  navigation?: PreviewNavigationControls
  zoom?: PreviewZoomControls
}

/** The file's find, page and zoom controls: in the host's bar when it has one, else a line of their own. */
export function PreviewToolbar({ onFind, navigation, zoom }: PreviewToolbarProps) {
  const hosted = useFileControlsHosted()
  const hostEdge = useFileControlsEdge()
  /** A single page or slide has nowhere to go, so it draws no page controls. */
  const pageNavigation = (edge?: 'start') =>
    navigation && navigation.total > 1 && <PreviewNavigationControls {...navigation} edge={edge} />
  if (hosted) {
    return (
      <FileControls>
        {onFind && <FindChip onOpen={onFind} />}
        {pageNavigation(onFind ? undefined : hostEdge)}
        {zoom && <PreviewZoomMenu {...zoom} />}
      </FileControls>
    )
  }
  return (
    <div className='flex h-10.25 shrink-0 items-center justify-between bg-[var(--surface-1)] px-4 max-md:h-auto max-md:min-h-11.25 max-md:flex-wrap max-md:gap-x-2 md:px-page-inline'>
      <div className='flex items-center gap-1'>{pageNavigation('start')}</div>
      <div className='flex items-center gap-1 max-md:ml-auto'>
        {zoom && <PreviewZoomMenu {...zoom} edge='end' />}
      </div>
    </div>
  )
}

interface PreviewNavigationControlsProps extends PreviewNavigationControls {
  /** The controls lead their row, so Previous's glyph sits on the content edge. */
  edge?: 'start'
}

function PreviewNavigationControls({
  current,
  total,
  label,
  onPrevious,
  onNext,
  edge,
}: PreviewNavigationControlsProps) {
  return (
    <>
      <Chip
        leftIcon={ChevronLeft}
        edge={edge}
        onClick={onPrevious}
        disabled={current <= 1}
        disabledReason={`Already on first ${label}`}
        aria-label={`Previous ${label}`}
      />
      <span className='min-w-18 text-center text-sm text-[var(--text-primary)]'>
        {current} / {total}
      </span>
      <Chip
        leftIcon={ChevronRight}
        onClick={onNext}
        disabled={current >= total}
        disabledReason={`Already on last ${label}`}
        aria-label={`Next ${label}`}
      />
    </>
  )
}

interface PreviewZoomMenuProps extends PreviewZoomControls {
  /** The chip ends its row, so its chevron sits on the content edge. */
  edge?: 'end'
}

/**
 * The zoom as one chip naming its level, opening Zoom in, Zoom out and Fit. Stepping keeps the menu
 * open, so the level can be walked without reopening it.
 */
function PreviewZoomMenu({
  label,
  onZoomOut,
  onZoomIn,
  canZoomOut = true,
  canZoomIn = true,
  onFit,
  edge,
}: PreviewZoomMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Chip rightIcon={ChevronDown} edge={edge} aria-label={`Zoom, ${label}`}>
          {label}
        </Chip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' width='menu'>
        <DropdownMenuItem
          disabled={!canZoomIn}
          onSelect={(event) => {
            event.preventDefault()
            onZoomIn()
          }}
        >
          <ZoomIn />
          Zoom in
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!canZoomOut}
          onSelect={(event) => {
            event.preventDefault()
            onZoomOut()
          }}
        >
          <ZoomOut />
          Zoom out
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onFit}>
          <SelectAll />
          Fit
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
