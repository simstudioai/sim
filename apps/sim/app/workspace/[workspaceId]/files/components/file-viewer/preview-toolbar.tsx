'use client'

import { Chip, cn } from '@sim/emcn'
import { ChevronLeft, ChevronRight, RefreshCw, ZoomIn, ZoomOut } from '@sim/emcn/icons'
import {
  FileControls,
  useFileControlsHosted,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-controls'
import { FindChip } from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-find'

interface PreviewNavigationControls {
  current: number
  total: number
  label: string
  onPrevious: () => void
  onNext: () => void
  canPrevious?: boolean
  canNext?: boolean
}

interface PreviewZoomControls {
  label: string
  onZoomOut: () => void
  onZoomIn: () => void
  canZoomOut?: boolean
  canZoomIn?: boolean
  onReset?: () => void
}

interface PreviewToolbarProps {
  /** Opens the file's find, as Cmd/Ctrl+F does. */
  onFind?: () => void
  navigation?: PreviewNavigationControls
  zoom?: PreviewZoomControls
  className?: string
}

/** The file's find, page and zoom controls: in the host's bar when it has one, else a line of their own. */
export function PreviewToolbar({ onFind, navigation, zoom, className }: PreviewToolbarProps) {
  const hosted = useFileControlsHosted()
  const find = onFind && <FindChip onOpen={onFind} />
  if (hosted) {
    return (
      <FileControls>
        {find}
        {navigation && <PreviewNavigationControls {...navigation} />}
        {zoom && <PreviewZoomControls {...zoom} />}
      </FileControls>
    )
  }
  return (
    <div
      className={cn(
        'flex h-[41px] shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--surface-1)] px-2 max-md:h-auto max-md:min-h-[45px] max-md:flex-wrap max-md:gap-x-2',
        className
      )}
    >
      <div className='flex items-center gap-1'>
        {find}
        {navigation && <PreviewNavigationControls {...navigation} />}
      </div>
      <div className='flex items-center gap-1 max-md:ml-auto'>
        {zoom && <PreviewZoomControls {...zoom} />}
      </div>
    </div>
  )
}

function PreviewNavigationControls({
  current,
  total,
  label,
  onPrevious,
  onNext,
  canPrevious = current > 1,
  canNext = current < total,
}: PreviewNavigationControls) {
  return (
    <>
      <Chip
        leftIcon={ChevronLeft}
        onClick={onPrevious}
        disabled={!canPrevious}
        aria-label={`Previous ${label}`}
      />
      <span className='min-w-[4.5rem] text-center text-sm text-[var(--text-primary)]'>
        {total > 0 ? `${current} / ${total}` : '0 / 0'}
      </span>
      <Chip
        leftIcon={ChevronRight}
        onClick={onNext}
        disabled={!canNext}
        aria-label={`Next ${label}`}
      />
    </>
  )
}

function PreviewZoomControls({
  label,
  onZoomOut,
  onZoomIn,
  canZoomOut = true,
  canZoomIn = true,
  onReset,
}: PreviewZoomControls) {
  return (
    <>
      {onReset && (
        <Chip leftIcon={RefreshCw} mobileIconOnly onClick={onReset} aria-label='Reset zoom'>
          Reset
        </Chip>
      )}
      <Chip leftIcon={ZoomOut} onClick={onZoomOut} disabled={!canZoomOut} aria-label='Zoom out' />
      <span className='min-w-[3.25rem] text-center text-sm text-[var(--text-primary)]'>
        {label}
      </span>
      <Chip leftIcon={ZoomIn} onClick={onZoomIn} disabled={!canZoomIn} aria-label='Zoom in' />
    </>
  )
}
